-- MTA migration 15: execution reliability for agent tasks (Prototype 1.3, Phase 2).
--
-- Fixes four defects found in the Prototype 1.2 task model (migration 13):
--   1. A worker that finished after the user asked to cancel still marked the task completed.
--   2. Claiming an interrupted task cleared a pending cancel / pause (the request was lost).
--   3. Nothing identified the worker holding a task, so a stale worker (lease lapsed, another
--      worker took over) could still overwrite newer state.
--   4. Status transitions were unchecked (a finished task could be moved back to "executing").
-- and adds the foundation for later live modification: a per-task instruction version.
--
-- Design:
--   * `worker_id` is a fencing token. start / claim issue a new one; checkpoint and finish must
--     present it. A mismatch changes NOTHING and tells the caller to stop (reason stale_worker).
--     It is a fence against stale workers of the same user, not a secret: the user can already
--     pause or cancel their own tasks.
--   * `instruction_version` starts at 1. A worker remembers the version it started with and
--     presents it; a newer version means "stop, the instructions changed" (reason superseded).
--     agent_task_revise is the only thing that raises it (compare-and-swap, so two concurrent
--     revisions cannot both win). Nothing in the Edge Function calls it yet: no live steering.
--   * A pending cancel always wins over completion and over failure. A pending pause does not
--     discard a finished result (a task that is already done is not paused).
--   * A pending cancel is never downgraded to pause, and never cleared by claim or resume.
--   * A trigger enforces the transition table, so even a buggy caller cannot reopen a finished task.
--
-- Additive: columns have defaults, so existing rows stay valid. The five task functions are
-- replaced (checkpoint and finish with new signatures; the old ones are dropped so there is no
-- unfenced overload). Rollback: supabase/rollbacks/20261218002000_agent_task_fencing.down.sql.

alter table public.agent_tasks
  add column worker_id uuid,
  add column worker_epoch integer not null default 0 check (worker_epoch >= 0),
  add column instruction_version integer not null default 1 check (instruction_version >= 1),
  add column instruction_log jsonb not null default '[]'::jsonb
    check (jsonb_typeof(instruction_log) = 'array' and jsonb_array_length(instruction_log) <= 20 and pg_column_size(instruction_log) <= 2048);

-- ── transition table + guard ─────────────────────────────────────────────
create or replace function private.task_transition_ok(p_old text, p_new text)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when p_old = p_new then true
    when p_old in ('completed', 'failed', 'cancelled') then false   -- finished tasks never reopen
    when p_new = 'received' then false                              -- nothing goes back to "received"
    when p_old = 'paused' then p_new in ('queued', 'cancelled')     -- resume goes through the queue
    when p_old = 'queued' then p_new in ('planning', 'paused', 'cancelled')
    else true                                                       -- an active task may move to any other state
  end
$$;
revoke all on function private.task_transition_ok(text, text) from public;

create or replace function private.agent_task_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status and not private.task_transition_ok(old.status, new.status) then
    raise exception 'A % task cannot become %.', old.status, new.status using errcode = 'P0001', hint = 'invalid_transition';
  end if;
  if new.seq < old.seq then
    raise exception 'Task sequence cannot go backwards.' using errcode = 'P0001', hint = 'stale_update';
  end if;
  if new.instruction_version < old.instruction_version then
    raise exception 'Instruction version cannot go backwards.' using errcode = 'P0001', hint = 'stale_update';
  end if;
  if private.task_is_final(old.status)
     and (new.results is distinct from old.results or new.steps_done is distinct from old.steps_done
          or new.error is distinct from old.error or new.params is distinct from old.params) then
    raise exception 'A finished task cannot be changed.' using errcode = 'P0001', hint = 'task_final';
  end if;
  return new;
end;
$$;
revoke all on function private.agent_task_guard() from public;
create trigger agent_tasks_guard before update on public.agent_tasks
  for each row execute function private.agent_task_guard();

create or replace function private.task_log_append(p_log jsonb, p_version integer, p_code text)
returns jsonb language sql volatile set search_path = '' as $$
  select coalesce(jsonb_agg(e order by ord), '[]'::jsonb) || jsonb_build_array(
           jsonb_build_object('v', p_version, 'at', clock_timestamp(), 'code', p_code))
    from jsonb_array_elements(p_log) with ordinality as t(e, ord)
   where ord > greatest(jsonb_array_length(p_log) - 19, 0)
$$;
revoke all on function private.task_log_append(jsonb, integer, text) from public;

-- ── start ────────────────────────────────────────────────────────────────
-- As before, plus: a task that starts running gets its first fencing token. A replay of an
-- existing task never hands out a token (only claim does).
create or replace function public.agent_task_start(
  p_business_id uuid, p_client_task_id uuid, p_conversation_id uuid, p_request text,
  p_kind text, p_params jsonb, p_plan jsonb, p_queue boolean default false, p_queue_after uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_member(p_business_id);
  v_row public.agent_tasks%rowtype;
  v_active integer;
begin
  if p_client_task_id is null then perform private.invalid('Missing task key.', 'invalid_task'); end if;
  perform pg_advisory_xact_lock(hashtextextended('task:' || v_uid::text || p_client_task_id::text, 0));
  select * into v_row from public.agent_tasks where user_id = v_uid and client_task_id = p_client_task_id;
  if found then return jsonb_build_object('replayed', true, 'task', to_jsonb(v_row) - 'worker_id'); end if;

  if p_conversation_id is not null and not exists (
       select 1 from public.assistant_conversations where id = p_conversation_id and user_id = v_uid and business_id = p_business_id) then
    perform private.invalid('Conversation not found.', 'conversation_not_found');
  end if;
  if p_queue_after is not null and not exists (
       select 1 from public.agent_tasks where id = p_queue_after and user_id = v_uid) then
    perform private.invalid('Task not found.', 'task_not_found');
  end if;
  select count(*) into v_active from public.agent_tasks
   where user_id = v_uid and not private.task_is_final(status) and status <> 'paused';
  if v_active >= 5 then
    perform private.invalid('You already have 5 tasks waiting. Let some finish first.', 'too_many_tasks');
  end if;

  insert into public.agent_tasks (user_id, business_id, conversation_id, client_task_id, request, kind, params, plan,
                                  status, queue_after, lease_until, events, worker_id, worker_epoch, instruction_log)
  values (v_uid, p_business_id, p_conversation_id, p_client_task_id, left(btrim(p_request), 600), p_kind,
          coalesce(p_params, '{}'::jsonb), coalesce(p_plan, '[]'::jsonb),
          case when p_queue then 'queued' else 'planning' end, p_queue_after,
          case when p_queue then null else clock_timestamp() + interval '60 seconds' end,
          jsonb_build_array(private.task_event(1, case when p_queue then 'queued' else 'planning' end, 'created', null)),
          case when p_queue then null else gen_random_uuid() end,
          case when p_queue then 0 else 1 end,
          jsonb_build_array(jsonb_build_object('v', 1, 'at', clock_timestamp(), 'code', 'created')))
  returning * into v_row;
  perform private.log_activity(p_business_id, v_uid, 'agent_task_started', v_row.id::text, jsonb_build_object('kind', p_kind));
  return jsonb_build_object('replayed', false, 'task', to_jsonb(v_row));
end;
$$;

-- ── checkpoint ───────────────────────────────────────────────────────────
-- Order of checks: task exists -> not finished -> caller is the current worker -> caller's
-- instructions are current -> pending pause / cancel -> record the step. Only the last two
-- change the task. Returns {control, status, stop, reason?}; stop = true means "do no more work".
drop function public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text);
create or replace function public.agent_task_checkpoint(
  p_task_id uuid, p_status text, p_current_step text, p_done jsonb default null,
  p_result_key text default null, p_result jsonb default null, p_code text default null,
  p_worker_id uuid default null, p_instruction_version integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_t public.agent_tasks%rowtype;
  v_status text;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  if p_status not in ('understanding', 'planning', 'retrieving', 'executing', 'awaiting_confirmation')
     or (p_code is not null and p_code !~ '^[a-z_]{1,40}$')
     or (p_result_key is not null and p_result_key !~ '^[a-z_]{1,40}$') then
    perform private.invalid('Invalid checkpoint.', 'invalid_checkpoint');
  end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  if private.task_is_final(v_t.status) then
    return jsonb_build_object('control', 'cancel', 'status', v_t.status, 'stop', true, 'reason', 'final');
  end if;
  -- Fencing: only the worker that holds the task may write to it. Nothing is changed otherwise.
  if v_t.worker_id is null or p_worker_id is null or v_t.worker_id <> p_worker_id then
    return jsonb_build_object('control', 'none', 'status', v_t.status, 'stop', true, 'reason', 'stale_worker');
  end if;
  if p_instruction_version is not null and p_instruction_version <> v_t.instruction_version then
    return jsonb_build_object('control', 'none', 'status', v_t.status, 'stop', true, 'reason', 'superseded');
  end if;

  -- A request to stop wins over further work, at this checkpoint.
  if v_t.control <> 'none' then
    v_status := case v_t.control when 'cancel' then 'cancelled' else 'paused' end;
    -- The step that just finished is still recorded: stopping never throws finished work away.
    update public.agent_tasks
       set status = v_status, control = 'none', seq = seq + 1, updated_at = clock_timestamp(), lease_until = null, worker_id = null,
           completed_at = case when v_status = 'cancelled' then clock_timestamp() end,
           steps_done = case when p_done is not null and not (steps_done @> jsonb_build_array(p_done))
                             then steps_done || jsonb_build_array(p_done) else steps_done end,
           results = case when p_result_key is not null then results || jsonb_build_object(p_result_key, p_result) else results end,
           events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, v_status, 'stopped_at_checkpoint', v_t.current_step)) else events end
     where id = p_task_id;
    return jsonb_build_object('control', v_t.control, 'status', v_status, 'stop', true, 'reason', 'control');
  end if;

  update public.agent_tasks
     set status = p_status, current_step = p_current_step, seq = seq + 1, updated_at = clock_timestamp(),
         lease_until = clock_timestamp() + interval '60 seconds',
         steps_done = case when p_done is not null and not (steps_done @> jsonb_build_array(p_done))
                           then steps_done || jsonb_build_array(p_done) else steps_done end,
         results = case when p_result_key is not null then results || jsonb_build_object(p_result_key, p_result) else results end,
         events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, p_status, p_code, p_current_step)) else events end
   where id = p_task_id;
  return jsonb_build_object('control', 'none', 'status', p_status, 'stop', false);
end;
$$;

-- ── finish ───────────────────────────────────────────────────────────────
-- Returns {applied, reason?, status, task?}. applied = true only when the task reached the
-- status the caller asked for. A pending cancel turns a "completed" or "failed" finish into
-- "cancelled" (the finished output is discarded: the user asked to stop).
drop function public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb);
create or replace function public.agent_task_finish(
  p_task_id uuid, p_status text, p_results jsonb default null, p_error jsonb default null, p_metrics jsonb default null,
  p_worker_id uuid default null, p_instruction_version integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_t public.agent_tasks%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  if p_status not in ('completed', 'failed') then perform private.invalid('Invalid status.', 'invalid_status'); end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  -- Already finished or cancelled: keep it as it is (the saved outcome lets a duplicate worker replay it).
  if private.task_is_final(v_t.status) then
    return jsonb_build_object('applied', false, 'reason', 'final', 'status', v_t.status, 'task', to_jsonb(v_t) - 'worker_id');
  end if;
  if v_t.worker_id is null or p_worker_id is null or v_t.worker_id <> p_worker_id then
    return jsonb_build_object('applied', false, 'reason', 'stale_worker', 'status', v_t.status);
  end if;
  if p_instruction_version is not null and p_instruction_version <> v_t.instruction_version then
    return jsonb_build_object('applied', false, 'reason', 'superseded', 'status', v_t.status);
  end if;

  if v_t.control = 'cancel' then
    update public.agent_tasks
       set status = 'cancelled', control = 'none', current_step = null, seq = seq + 1, lease_until = null, worker_id = null,
           updated_at = clock_timestamp(), completed_at = clock_timestamp(),
           events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, 'cancelled', 'cancelled_before_finish', null)) else events end
     where id = p_task_id returning * into v_t;
    return jsonb_build_object('applied', false, 'reason', 'cancel_requested', 'status', 'cancelled');
  end if;

  update public.agent_tasks
     set status = p_status, control = 'none', current_step = null, seq = seq + 1,
         results = case when p_results is not null then results || p_results else results end,
         error = case when p_status = 'failed' then coalesce(p_error, '{"code":"failed"}'::jsonb) end,
         metrics = coalesce(p_metrics, metrics), lease_until = null, worker_id = null,
         updated_at = clock_timestamp(), completed_at = clock_timestamp(),
         events = events || jsonb_build_array(private.task_event(seq + 1, p_status, null, null))
   where id = p_task_id
   returning * into v_t;
  perform private.log_activity(v_t.business_id, v_uid, 'agent_task_' || p_status, v_t.id::text,
                               jsonb_build_object('kind', v_t.kind, 'steps', jsonb_array_length(v_t.steps_done)));
  return jsonb_build_object('applied', true, 'status', v_t.status, 'task', to_jsonb(v_t) - 'worker_id');
end;
$$;

-- ── control (pause / resume / cancel) ────────────────────────────────────
-- Changes from migration 13:
--   * pause never downgrades a pending cancel;
--   * resume of a task that has a pause pending (still running) withdraws the pause;
--   * resume never clears a pending cancel;
--   * a task stopped immediately loses its worker token (a revived worker is fenced out).
create or replace function public.agent_task_control(p_task_id uuid, p_action text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_t public.agent_tasks%rowtype;
  v_running boolean;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  if p_action not in ('pause', 'resume', 'cancel') then perform private.invalid('Unknown action.', 'invalid_action'); end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  if private.task_is_final(v_t.status) then
    return jsonb_build_object('applied', false, 'reason', 'already_finished', 'task', to_jsonb(v_t) - 'results' - 'worker_id');
  end if;
  v_running := v_t.lease_until is not null and v_t.lease_until > clock_timestamp()
               and v_t.status in ('understanding', 'planning', 'retrieving', 'executing');

  if p_action = 'resume' then
    if v_t.status = 'paused' then
      update public.agent_tasks set status = 'queued', control = 'none', seq = seq + 1, updated_at = clock_timestamp(),
             events = events || jsonb_build_array(private.task_event(seq + 1, 'queued', 'resume_requested', null))
       where id = p_task_id returning * into v_t;
    elsif v_t.control = 'pause' then
      update public.agent_tasks set control = 'none', seq = seq + 1, updated_at = clock_timestamp()
       where id = p_task_id returning * into v_t;
    else
      return jsonb_build_object('applied', false, 'reason', case when v_t.control = 'cancel' then 'cancel_pending' else 'not_paused' end,
                                'task', to_jsonb(v_t) - 'results' - 'worker_id');
    end if;
  elsif v_running then
    if v_t.control = 'cancel' and p_action = 'pause' then
      return jsonb_build_object('applied', false, 'reason', 'cancel_pending', 'task', to_jsonb(v_t) - 'results' - 'worker_id');
    end if;
    update public.agent_tasks set control = p_action, seq = seq + 1, updated_at = clock_timestamp()
     where id = p_task_id returning * into v_t;
  else
    update public.agent_tasks
       set status = case p_action when 'cancel' then 'cancelled' else 'paused' end, control = 'none', lease_until = null, worker_id = null,
           seq = seq + 1, updated_at = clock_timestamp(),
           completed_at = case when p_action = 'cancel' then clock_timestamp() end,
           events = events || jsonb_build_array(private.task_event(seq + 1, case p_action when 'cancel' then 'cancelled' else 'paused' end, 'requested', null))
     where id = p_task_id returning * into v_t;
  end if;
  perform private.log_activity(v_t.business_id, v_uid, case p_action when 'cancel' then 'agent_task_cancelled' when 'pause' then 'agent_task_paused' else 'agent_task_resumed' end, v_t.id::text, jsonb_build_object('requested_while_running', v_running));
  return jsonb_build_object('applied', true, 'running', v_running, 'task', to_jsonb(v_t) - 'results' - 'worker_id');
end;
$$;

-- ── claim a queued/interrupted task for running ──────────────────────────
-- Returns the task (with a NEW fencing token) when it may run now. A pending pause / cancel is
-- honoured here instead of being cleared: the task is stopped and returned with that status and
-- no token. null when it must not run (finished, paused, waiting, or someone else holds it).
create or replace function public.agent_task_claim(p_task_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_t public.agent_tasks%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  if private.task_is_final(v_t.status) or v_t.status = 'paused' or v_t.status = 'awaiting_confirmation' then return null; end if;
  if v_t.queue_after is not null and exists (
       select 1 from public.agent_tasks a where a.id = v_t.queue_after and not private.task_is_final(a.status)) then
    return null;  -- still waiting for the task it was queued behind
  end if;
  if v_t.lease_until is not null and v_t.lease_until > clock_timestamp() and v_t.status <> 'queued' then return null; end if;  -- someone is running it

  if v_t.control <> 'none' then
    update public.agent_tasks
       set status = case v_t.control when 'cancel' then 'cancelled' else 'paused' end, control = 'none', lease_until = null, worker_id = null,
           seq = seq + 1, updated_at = clock_timestamp(),
           completed_at = case when v_t.control = 'cancel' then clock_timestamp() end,
           events = case when jsonb_array_length(events) < 39
                         then events || jsonb_build_array(private.task_event(seq + 1, case v_t.control when 'cancel' then 'cancelled' else 'paused' end, 'stopped_before_start', null)) else events end
     where id = p_task_id returning * into v_t;
    return to_jsonb(v_t) - 'worker_id';
  end if;

  update public.agent_tasks
     set status = 'planning', control = 'none', lease_until = clock_timestamp() + interval '60 seconds',
         worker_id = gen_random_uuid(), worker_epoch = worker_epoch + 1,
         seq = seq + 1, updated_at = clock_timestamp(),
         events = case when jsonb_array_length(events) < 39
                       then events || jsonb_build_array(private.task_event(seq + 1, 'planning', case when v_t.status = 'queued' then 'started' else 'recovered' end, null)) else events end
   where id = p_task_id returning * into v_t;
  return to_jsonb(v_t);
end;
$$;

-- ── revise: the only way to change a task's instruction version ──────────
-- Compare-and-swap on the version the caller last saw, so of two concurrent revisions exactly
-- one applies and the other is told to re-read. The worker currently running the task is fenced
-- out (its token is cleared) and the task is re-queued under the new version; a paused task
-- stays paused and a queued one stays queued. A pending pause / cancel is kept.
-- NOT called by the Edge Function in this phase: it is the foundation for live modification.
create or replace function public.agent_task_revise(p_task_id uuid, p_expected_version integer, p_code text default 'revised')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_t public.agent_tasks%rowtype;
  v_new integer;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated'; end if;
  if p_expected_version is null or p_code !~ '^[a-z_]{1,40}$' then perform private.invalid('Invalid revision.', 'invalid_revision'); end if;
  select * into v_t from public.agent_tasks where id = p_task_id and user_id = v_uid for update;
  if not found then perform private.invalid('Task not found.', 'task_not_found'); end if;
  if private.task_is_final(v_t.status) then
    return jsonb_build_object('applied', false, 'reason', 'already_finished', 'instruction_version', v_t.instruction_version);
  end if;
  if v_t.instruction_version <> p_expected_version then
    return jsonb_build_object('applied', false, 'reason', 'version_conflict', 'instruction_version', v_t.instruction_version);
  end if;
  v_new := v_t.instruction_version + 1;
  update public.agent_tasks
     set instruction_version = v_new,
         instruction_log = private.task_log_append(instruction_log, v_new, p_code),
         worker_id = null, lease_until = null,
         status = case when status in ('paused', 'queued') then status else 'queued' end,
         seq = seq + 1, updated_at = clock_timestamp(),
         events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, case when status in ('paused', 'queued') then status else 'queued' end, p_code, null)) else events end
   where id = p_task_id returning * into v_t;
  return jsonb_build_object('applied', true, 'instruction_version', v_new, 'task', to_jsonb(v_t) - 'results' - 'worker_id');
end;
$$;

revoke all on function
  public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text, uuid, integer),
  public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb, uuid, integer),
  public.agent_task_revise(uuid, integer, text)
from public, anon;
grant execute on function
  public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text, uuid, integer),
  public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb, uuid, integer),
  public.agent_task_revise(uuid, integer, text)
to authenticated;
