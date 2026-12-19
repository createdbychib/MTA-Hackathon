# MTA Prototype 1.3 — Phase 2 report: task reliability fixes

Date: 2026-12-18. Scope: Phase 2 only, as authorised. No provider integration, no new credentials, no spending, no remote database touched.

## 1. Summary of changes

Phase 1 confirmed four defects in the task engine (migration 13 and the runner): `finish` ignored a pending cancel; `claim` (resume) cleared a pending cancel; nothing identified which worker owned a task, so a stale worker could overwrite a newer one; and status transitions were unchecked. Migration 15 and a runner update fix these:

| Item | Fix |
|---|---|
| 1 Worker identity + fencing | `worker_id` token issued by `agent_task_start` / `agent_task_claim` (with `worker_epoch`); required on `checkpoint` and `finish`. A mismatch changes nothing and returns `stale_worker`. |
| 2 Cancel vs completion | `finish` and `fail` honour a pending cancel: the task ends `cancelled`, never `completed` (cancel also beats failure). A pending pause does not discard a finished result. |
| 3 Resume vs cancel | `claim` honours a pending cancel or pause; cancel is never downgraded to pause or cleared by resume; resume withdraws a pending pause. |
| 4 Instruction versioning | `instruction_version` plus `agent_task_revise` (compare-and-set, capped `instruction_log`). A revision fences the running worker (it gets `superseded`) and re-queues. Not called by the Edge Function: no live steering yet. |
| 5 Transitions + stale updates | `agent_tasks_guard` trigger rejects invalid transitions, version/seq regressions and any change to results, steps, error or params after a final state. |
| 6 Analytics states | New pure `combineLoads` helper; Analytics shows distinct loading, updating, stale-with-error (refresh vs changed filters), partial error and full error states and keeps the last good figures. Original defect reproduced in the browser on the Phase 1 baseline: with `analytics_timeseries` blocked, Overview showed KPIs with no chart and no message. |

## 2. Files changed

New:
- `supabase/migrations/20261218002000_agent_task_fencing.sql` — migration 15 (local only).
- `supabase/rollbacks/20261218002000_agent_task_fencing.down.sql` — rollback.
- `scripts/db/test-rollback.sh` (+ npm script `test:db:rollback`) — proves up/down/up on a scratch DB.
- `supabase/tests/database/12_agent_task_fencing.test.sql` — 74 pgTAP tests.
- `src/lib/analytics/load-status.ts` — status model for analytics loads.
- `tests/analytics/load-status.test.ts` — 12 tests.
- `scripts/e2e/analytics-states.mjs` — 27 browser checks per viewport.

Modified:
- `supabase/functions/_shared/muyiwa/agent/run.ts` — carries token and version; handles `stale_worker`, `superseded`, cancel-after-finish, honoured pending control.
- `supabase/tests/database/10_agent_tasks.test.sql` — pass the worker token.
- `tests/muyiwa/agent.test.ts` — 12 new race tests (39 total).
- `src/lib/analytics/use-load.ts`, `src/lib/analytics/api.ts`, `src/components/analytics/analytics-workspace.tsx` — states and banners.
- `scripts/e2e/integrity.ts` — token-aware, 12 new checks; the old "finish after cancel request completes" expectation (documenting the defect) now asserts `cancelled`.
- `scripts/e2e/recovery.mjs` — fixture rewinds completed tasks (impossible in reality) so it now disables the guard trigger only inside its own transaction; new scenario: Resume with a pending cancel ends cancelled and the ledger is unchanged.
- `package.json` — one line, `test:db:rollback`.
- Docs: `docs/ENGINEERING_JOURNAL.md`, `docs/DATABASE.md`, `docs/PROTOTYPE_1_3_ASSESSMENT.md`, this report.

Migrations 9–14 are unmodified.

## 3. Migration 15 SQL

Full text in Appendix A (`supabase/migrations/20261218002000_agent_task_fencing.sql`, 390 lines).

## 4. Rollback procedure

Full text in Appendix B. Steps:
1. Deploy the previous (1.2) Edge Function build first. Order matters: the 1.2 build calls the old signatures and works only after rollback; the 1.3 build works only after migration 15.
2. Run `supabase/rollbacks/20261218002000_agent_task_fencing.down.sql`: drops the trigger, helpers and new functions; restores the migration-13 functions and grants; drops the four columns.
3. Irreversible part: the data in `worker_id`, `worker_epoch`, `instruction_version`, `instruction_log` (fencing tokens and revision history). Task results, steps and statuses are kept. Tasks in flight at rollback lose their fence and are recovered through lease expiry and Resume.
4. `npm run test:db:rollback` proved on a scratch database that rollback restores the migration-14 function bodies and columns exactly and that re-applying migration 15 gives identical functions.

## 5. Tests executed (actual results, final tree)

| Suite | Result |
|---|---|
| unit | 8 / 8 |
| voice | 116 / 116 |
| muyiwa | 302 / 302 (baseline 290, +12 race tests) |
| analytics | 35 / 35 (baseline 23, +12) |
| agent-ui | 10 / 10 |
| pgTAP (`test:db`) | 657 / 657 across 12 files (baseline 582) |
| rollback script | passes: state restored exactly, re-apply identical |
| typecheck, typecheck:functions, lint | clean |
| `bundle:function` | succeeds |
| `next build` | succeeds (compiled; telemetry and Cloudflare hosts were blocked by the sandbox proxy, which does not affect the build) |

Focused tests requested: cancel during active execution, worker completion after cancel, cancel while resuming, stale worker vs newer task, concurrent modifications (8 parallel revisions → one winner; 6 parallel claims → one token; cancel racing claim ×5), instruction version changes, analytics stale/error recovery — all present and passing. Mutation checks: with `finish` ignoring cancel, `claim` clearing control, or `checkpoint` skipping the fence, each mutation was caught by a test; the migration was restored byte-identical afterwards.

## 6. Browser E2E (local stand-in stack, real PostgreSQL 16 + RLS, Playwright on Chrome)

| Suite | Desktop | Mobile |
|---|---|---|
| analytics | 30 / 30 | 30 / 30 |
| analytics-states (new) | 27 / 27 | 27 / 27 |
| agent | 30 / 30 | 30 / 30 |
| recovery | 12 / 12 | 12 / 12 |
| forecast | 4 / 4 | 4 / 4 |
| voice | 24 / 24 | — |
| HTTP integrity | 100 / 100 (88 + 12 new) | — |

Pre-change browser baseline (on a copy without Phase 2): analytics 30/30 ×2, agent 30/30 ×2, recovery 10/10 ×2, voice 24/24, forecast 4/4 ×2, integrity 88/88.

Corrections and harness notes, stated plainly:
- I once reported the baseline servers stopped when they were not (the `ss` command is not installed, and my fallback printed success regardless). The first analytics-states run therefore hit the old code and reproduced the original defect. I killed those processes, verified the working directory of the new server, and reran; the baseline results themselves were valid. At the end I verified with `lsof` that nothing of mine is still listening.
- `analytics-states` first failed one check (A1) because the partial-error banner wording said "below" when nothing is shown below; I fixed the wording and loosened the exact-string expectation. `recovery.mjs` failed because the new guard correctly refuses its fixture rewinding a completed task; I changed the fixture, not the guard.
- These are simulated browser tests against a stand-in stack: no real-device testing, and no real Supabase, Deno or Gemini.

## 7. Remaining defects and risks

- Analytics states verified only through the stand-in stack, not on real Supabase or a real device.
- `modifying`, `cancelling` and `recovering` are not stored statuses; they are still inferred in the UI.
- `agent_task_revise` is unused by the Edge Function; a superseded worker's in-flight step result is discarded rather than reused (Phase 5).
- The fence token is readable by the task owner. It is not a secret (the owner can already pause or cancel their own task) and is stripped from replay and control results, but it must never be treated as authentication.
- Deploy ordering is strict (see section 4); a mixed fleet of old function and new database fails closed (the old build is refused), it does not corrupt data.
- Not verified: the real Deno runtime, real Supabase, real Gemini.
- `muyiwa_tts` Stage A is still open pending your diagnostic output. Remote status of migrations 9–14 is unknown, so migration 15 may need earlier ones applied first.

## 8. Remote and production

No remote migration was applied. No remote or production database was touched, and `db:push` was never run. Migration 15 exists only as a local file and was applied only to local PostgreSQL instances at /tmp/pg and a scratch rollback DB.

## 9. Providers, credentials, spending

No provider integration was added. No new credentials were created or used. No spend, including the $8 OpenRouter allocation, which is untouched. No Gemini or other external call was made.

## 10. Architecture assessment and recommended next phase

The task engine now has the properties live orchestration needs: single-owner execution via fencing, durable control (cancel always wins), versioned instructions, guarded transitions and honest UI states. What it still lacks is steering from the user's side (the Edge Function never calls `agent_task_revise`) and stored transitional statuses. Neither blocks speech work.

Recommended next phase: **Phase 3 — speech provider experiments**, starting with the Nigerian speech dataset manifest and recording protocol (synthetic scripts only, language ID evaluated separately from transcription, "Juwon" must not flip English to Yoruba), then provider comparisons within the free-only default. Closing `muyiwa_tts` Stage A first would remove the biggest unknown. Phases 4 and 5 stay recommendations.

I am stopping here and waiting for your explicit authorisation.

---

## Appendix A — migration 15

```sql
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

```

## Appendix B — rollback

```sql
-- ROLLBACK for migration 15 (20261218002000_agent_task_fencing.sql). NOT a migration: it lives outside
-- supabase/migrations so the CLI never applies it by itself. Run it by hand, in one transaction, only if
-- migration 15 has to be undone.
--
-- Effects:
--   * Restores the five Prototype 1.2 task functions exactly as migration 13 defined them (text copied
--     from that file), and drops the new ones (agent_task_revise, the fenced checkpoint / finish).
--   * Drops the transition guard trigger and its helpers.
--   * Drops the columns worker_id, worker_epoch, instruction_version, instruction_log.
-- IRREVERSIBLE PART: the data in those four columns is discarded (fencing tokens are transient;
-- instruction versions / log would be lost, but nothing reads them before Phase 5). No task, result,
-- step or ledger row is touched.
-- Deploy order if reverting: first redeploy the previous Edge Function build (it calls the old
-- signatures), then run this. The new Edge Function build cannot run against the rolled-back database.
begin;

drop function if exists public.agent_task_revise(uuid, integer, text);
drop function if exists public.agent_task_finish(uuid, text, jsonb, jsonb, jsonb, uuid, integer);
drop function if exists public.agent_task_checkpoint(uuid, text, text, jsonb, text, jsonb, text, uuid, integer);
drop trigger if exists agent_tasks_guard on public.agent_tasks;
drop function if exists private.agent_task_guard();
drop function if exists private.task_transition_ok(text, text);
drop function if exists private.task_log_append(jsonb, integer, text);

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

alter table public.agent_tasks
  drop column if exists instruction_log,
  drop column if exists instruction_version,
  drop column if exists worker_epoch,
  drop column if exists worker_id;

commit;

```
