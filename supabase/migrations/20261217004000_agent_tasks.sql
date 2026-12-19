-- MTA migration 13: durable agent tasks (Prototype 1.2).
--
-- An agent task is a multi-step, READ-ONLY analysis Muyiwa carries out for a
-- request such as "why did my expenses go up?". It is separate from
-- assistant_turns (migration 7/9): a turn is one request/response and holds a
-- per-user lock, whereas a task can be queued, paused, resumed or cancelled and
-- can outlive the request that started it.
--
-- Financial writes are NEVER performed by a task. If a request needs one, the
-- task only records the pending operation id (pending_actions) and the existing
-- confirmation flow (assistant_prepare/confirm_operation) still applies.
--
-- The Edge Function (running as the signed-in user) is the only writer, and
-- only through the SECURITY DEFINER functions below. Clients read their own
-- rows (RLS) and may request pause / resume / cancel.
--
-- Recovery: a task whose lease has expired while still active was interrupted.
-- Because steps are read-only and recorded in steps_done, it can be resumed and
-- will skip the steps already finished. Cancelling never rolls anything back:
-- there is nothing to roll back.

create table public.agent_tasks (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  business_id      uuid not null references public.businesses (id) on delete cascade,
  conversation_id  uuid references public.assistant_conversations (id) on delete set null,
  client_task_id   uuid not null,
  request          text not null check (char_length(request) between 1 and 600),
  kind             text not null check (kind in (
    'period_summary', 'period_compare', 'top_debtors', 'restock_list', 'expense_change',
    'inactive_customers', 'forecast', 'business_impact', 'restock_advice')),
  params           jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object' and pg_column_size(params) <= 2048),
  status           text not null default 'received' check (status in (
    'received', 'understanding', 'planning', 'retrieving', 'executing',
    'awaiting_confirmation', 'paused', 'queued', 'completed', 'failed', 'cancelled')),
  control          text not null default 'none' check (control in ('none', 'pause', 'cancel')),
  plan             jsonb not null default '[]'::jsonb check (jsonb_typeof(plan) = 'array' and jsonb_array_length(plan) <= 12 and pg_column_size(plan) <= 4096),
  steps_done       jsonb not null default '[]'::jsonb check (jsonb_typeof(steps_done) = 'array' and jsonb_array_length(steps_done) <= 12 and pg_column_size(steps_done) <= 4096),
  current_step     text check (current_step is null or current_step ~ '^[a-z_]{1,40}$'),
  results          jsonb not null default '{}'::jsonb check (jsonb_typeof(results) = 'object' and pg_column_size(results) <= 65536),
  pending_actions  jsonb not null default '[]'::jsonb check (jsonb_typeof(pending_actions) = 'array' and jsonb_array_length(pending_actions) <= 5),
  confirmations    jsonb not null default '[]'::jsonb check (jsonb_typeof(confirmations) = 'array' and jsonb_array_length(confirmations) <= 5),
  error            jsonb check (error is null or pg_column_size(error) <= 1024),
  events           jsonb not null default '[]'::jsonb check (jsonb_typeof(events) = 'array' and jsonb_array_length(events) <= 40 and pg_column_size(events) <= 8192),
  seq              integer not null default 1 check (seq between 1 and 10000),
  queue_after      uuid references public.agent_tasks (id) on delete set null,
  metrics          jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object' and pg_column_size(metrics) <= 2048),
  lease_until      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  completed_at     timestamptz,
  unique (user_id, client_task_id)
);

create index agent_tasks_user_active_idx on public.agent_tasks (user_id, created_at desc)
  where status not in ('completed', 'failed', 'cancelled');
create index agent_tasks_business_recent_idx on public.agent_tasks (business_id, created_at desc);

alter table public.agent_tasks enable row level security;
create policy "agent_tasks: owner reads" on public.agent_tasks
  for select to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id));
-- No insert/update/delete policies and no table grants for writes: only the functions below write.
revoke all on public.agent_tasks from public, anon, authenticated;
grant select on public.agent_tasks to authenticated;
grant select, insert, update on public.agent_tasks to service_role;

-- ── helpers ──────────────────────────────────────────────────────────────
create or replace function private.task_event(p_seq integer, p_status text, p_code text, p_step text)
returns jsonb language sql volatile set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('seq', p_seq, 'status', p_status, 'code', p_code, 'step', p_step, 'at', clock_timestamp()))
$$;
revoke all on function private.task_event(integer, text, text, text) from public;

create or replace function private.task_is_final(p_status text) returns boolean
language sql immutable set search_path = '' as $$ select p_status in ('completed', 'failed', 'cancelled') $$;
revoke all on function private.task_is_final(text) from public;

-- ── start ────────────────────────────────────────────────────────────────
-- Idempotent on (user, client_task_id): a retry returns the same task.
-- `p_queue` puts the task behind the user's other active tasks (status queued).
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
  if found then return jsonb_build_object('replayed', true, 'task', to_jsonb(v_row)); end if;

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
                                  status, queue_after, lease_until, events)
  values (v_uid, p_business_id, p_conversation_id, p_client_task_id, left(btrim(p_request), 600), p_kind,
          coalesce(p_params, '{}'::jsonb), coalesce(p_plan, '[]'::jsonb),
          case when p_queue then 'queued' else 'planning' end, p_queue_after,
          case when p_queue then null else clock_timestamp() + interval '60 seconds' end,
          jsonb_build_array(private.task_event(1, case when p_queue then 'queued' else 'planning' end, 'created', null)))
  returning * into v_row;
  perform private.log_activity(p_business_id, v_uid, 'agent_task_started', v_row.id::text, jsonb_build_object('kind', p_kind));
  return jsonb_build_object('replayed', false, 'task', to_jsonb(v_row));
end;
$$;

-- ── checkpoint ───────────────────────────────────────────────────────────
-- Called by the runner between steps. Records the step that just finished,
-- merges its result facts, extends the lease and returns the control flag:
-- 'cancel' (stop: the task is now cancelled), 'pause' (stop: now paused) or 'none'.
create or replace function public.agent_task_checkpoint(
  p_task_id uuid, p_status text, p_current_step text, p_done jsonb default null,
  p_result_key text default null, p_result jsonb default null, p_code text default null)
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
    return jsonb_build_object('control', 'cancel', 'status', v_t.status, 'stop', true);
  end if;

  -- A request to stop wins over further work, at this checkpoint.
  if v_t.control <> 'none' then
    v_status := case v_t.control when 'cancel' then 'cancelled' else 'paused' end;
    -- The step that just finished is still recorded: stopping never throws finished work away.
    update public.agent_tasks
       set status = v_status, control = 'none', seq = seq + 1, updated_at = clock_timestamp(), lease_until = null,
           completed_at = case when v_status = 'cancelled' then clock_timestamp() end,
           steps_done = case when p_done is not null and not (steps_done @> jsonb_build_array(p_done))
                             then steps_done || jsonb_build_array(p_done) else steps_done end,
           results = case when p_result_key is not null then results || jsonb_build_object(p_result_key, p_result) else results end,
           events = case when jsonb_array_length(events) < 39 then events || jsonb_build_array(private.task_event(seq + 1, v_status, 'stopped_at_checkpoint', v_t.current_step)) else events end
     where id = p_task_id;
    return jsonb_build_object('control', v_t.control, 'status', v_status, 'stop', true);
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
create or replace function public.agent_task_finish(
  p_task_id uuid, p_status text, p_results jsonb default null, p_error jsonb default null, p_metrics jsonb default null)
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
  if private.task_is_final(v_t.status) then return to_jsonb(v_t); end if;  -- already finished or cancelled: keep it
  update public.agent_tasks
     set status = p_status, control = 'none', current_step = null, seq = seq + 1,
         results = case when p_results is not null then results || p_results else results end,
         error = case when p_status = 'failed' then coalesce(p_error, '{"code":"failed"}'::jsonb) end,
         metrics = coalesce(p_metrics, metrics), lease_until = null,
         updated_at = clock_timestamp(), completed_at = clock_timestamp(),
         events = events || jsonb_build_array(private.task_event(seq + 1, p_status, null, null))
   where id = p_task_id
   returning * into v_t;
  perform private.log_activity(v_t.business_id, v_uid, 'agent_task_' || p_status, v_t.id::text,
                               jsonb_build_object('kind', v_t.kind, 'steps', jsonb_array_length(v_t.steps_done)));
  return to_jsonb(v_t);
end;
$$;

-- ── control (pause / resume / cancel) ────────────────────────────────────
-- A task that is actually running (live lease) is asked to stop and does so at its
-- next checkpoint. One that is not running (queued, paused, interrupted) changes
-- state immediately. Nothing is ever rolled back: tasks do not write financial records.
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
    return jsonb_build_object('applied', false, 'reason', 'already_finished', 'task', to_jsonb(v_t) - 'results');
  end if;
  v_running := v_t.lease_until is not null and v_t.lease_until > clock_timestamp()
               and v_t.status in ('understanding', 'planning', 'retrieving', 'executing');

  if p_action = 'resume' then
    if v_t.status <> 'paused' then
      return jsonb_build_object('applied', false, 'reason', 'not_paused', 'task', to_jsonb(v_t) - 'results');
    end if;
    update public.agent_tasks set status = 'queued', control = 'none', seq = seq + 1, updated_at = clock_timestamp(),
           events = events || jsonb_build_array(private.task_event(seq + 1, 'queued', 'resume_requested', null))
     where id = p_task_id returning * into v_t;
  elsif v_running then
    update public.agent_tasks set control = p_action, seq = seq + 1, updated_at = clock_timestamp()
     where id = p_task_id returning * into v_t;
  else
    update public.agent_tasks
       set status = case p_action when 'cancel' then 'cancelled' else 'paused' end, control = 'none', lease_until = null,
           seq = seq + 1, updated_at = clock_timestamp(),
           completed_at = case when p_action = 'cancel' then clock_timestamp() end,
           events = events || jsonb_build_array(private.task_event(seq + 1, case p_action when 'cancel' then 'cancelled' else 'paused' end, 'requested', null))
     where id = p_task_id returning * into v_t;
  end if;
  perform private.log_activity(v_t.business_id, v_uid, case p_action when 'cancel' then 'agent_task_cancelled' when 'pause' then 'agent_task_paused' else 'agent_task_resumed' end, v_t.id::text, jsonb_build_object('requested_while_running', v_running));
  return jsonb_build_object('applied', true, 'running', v_running, 'task', to_jsonb(v_t) - 'results');
end;
$$;

-- ── claim a queued/interrupted task for running ──────────────────────────
-- Returns the task when it may run now: queued with nothing ahead of it, or
-- active but interrupted (lease expired). Takes a fresh lease. null otherwise.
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
  update public.agent_tasks
     set status = 'planning', control = 'none', lease_until = clock_timestamp() + interval '60 seconds',
         seq = seq + 1, updated_at = clock_timestamp(),
         events = case when jsonb_array_length(events) < 39
                       then events || jsonb_build_array(private.task_event(seq + 1, 'planning', case when v_t.status = 'queued' then 'started' else 'recovered' end, null)) else events end
   where id = p_task_id returning * into v_t;
  return to_jsonb(v_t);
end;
$$;

revoke all on function
  public.agent_task_start(uuid, uuid, uuid, text, text, jsonb, jsonb, boolean, uuid),
  public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text),
  public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb),
  public.agent_task_control(uuid, text),
  public.agent_task_claim(uuid)
from public, anon;
grant execute on function
  public.agent_task_start(uuid, uuid, uuid, text, text, jsonb, jsonb, boolean, uuid),
  public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text),
  public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb),
  public.agent_task_control(uuid, text),
  public.agent_task_claim(uuid)
to authenticated;

-- ── Realtime: push task changes to the owner (codes and ids only; results stay in the row) ──
create or replace function private.broadcast_task()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform realtime.send(
      jsonb_build_object('task_id', new.id, 'kind', new.kind, 'status', new.status, 'control', new.control,
                         'current_step', new.current_step, 'seq', new.seq, 'steps_done', new.steps_done,
                         'plan', new.plan, 'events', new.events, 'updated_at', new.updated_at),
      'task', 'muyiwa:' || new.user_id::text, true);
  exception when others then null;
  end;
  return null;
end;
$$;
revoke all on function private.broadcast_task() from public;
create trigger agent_tasks_broadcast
  after insert or update of status, seq, control on public.agent_tasks
  for each row execute function private.broadcast_task();
