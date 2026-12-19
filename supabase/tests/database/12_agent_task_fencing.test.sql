-- ═════════════════════════════════════════════════════════════════════════
-- Agent task execution reliability (migration 15): worker fencing, cancel and
-- resume races, instruction versions, concurrent revisions, transition guard.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b

create schema tests;
create function tests.login_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end $$;
create function tests.login_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
end $$;
create function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'none', true);
end $$;
create function tests.err_hint(p_sql text) returns text language plpgsql as $$
declare h text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), 'sqlstate:' || sqlstate);
end $$;
grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

insert into auth.users (id, email, raw_user_meta_data) values
  (:'user_a', 'ade@example.test', '{"full_name":"Ade"}'),
  (:'user_b', 'bola@example.test', '{"full_name":"Bola"}');

select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Stores', null) as biz_b \gset
select tests.login_as(:'user_a');


\set plan '[{"id":"overview","tool":"analytics_overview"},{"id":"series","tool":"analytics_timeseries"}]'

select tests.logout();
-- helper: start a running task and capture its id and fencing token as :idN / :wN
create function tests.new_task(p_biz uuid, p_kind text default 'period_summary') returns uuid language plpgsql as $$
declare v_id uuid := gen_random_uuid();
begin
  perform public.agent_task_start(p_biz, v_id, null, 'x', p_kind, '{}', '[]');
  return (select id from public.agent_tasks where client_task_id = v_id);
end $$;
grant execute on function tests.new_task(uuid, text) to authenticated;
create function tests.lapse(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);  -- superuser: simulate a worker that died (lease expired)
  update public.agent_tasks set lease_until = now() - interval '5 minutes' where id = p_id;
  perform set_config('role', 'authenticated', true);
end $$;
grant execute on all functions in schema tests to anon, authenticated;

select tests.login_as(:'user_a');

-- ── 1. fencing: only the current worker may write ────────────────────────
select tests.new_task(:'biz_a') as id1 \gset
select worker_id as w1, seq as s1, worker_epoch as e1 from public.agent_tasks where id = :'id1' \gset
select is(:'e1'::int, 1, 'a started task is on its first worker epoch');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', '{"id":"overview","ok":true}', 'overview', '{"n":1}', 'x', gen_random_uuid()) ->> 'reason', 'stale_worker',
  'a checkpoint with the wrong worker token is refused');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', null, null, null, null) ->> 'reason', 'stale_worker',
  'a checkpoint with no token (a pre-fencing caller) is refused');
select is(public.agent_task_finish(:'id1', 'completed', '{"x":1}', null, null, gen_random_uuid()) ->> 'reason', 'stale_worker', 'finish with the wrong token is refused');
select is((select seq from public.agent_tasks where id = :'id1'), :'s1'::int, 'a refused write changes nothing (seq unchanged)');
select is((select results = '{}'::jsonb and status = 'planning' from public.agent_tasks where id = :'id1'), true, 'results and status untouched by the stale writes');

-- takeover: the worker dies, another claims, the first comes back
select tests.lapse(:'id1');
select is(public.agent_task_claim(:'id1') ->> 'status', 'planning', 'an interrupted task can be taken over');
select worker_id as w1b, worker_epoch as e1b from public.agent_tasks where id = :'id1' \gset
select isnt(:'w1b'::text, :'w1'::text, 'the takeover issues a new token');
select is(:'e1b'::int, 2, 'and counts the takeover');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', '{"id":"overview","ok":true}', 'overview', '{"n":99}', 'x', :'w1') ->> 'reason', 'stale_worker',
  'the original worker, back after the takeover, is told to stop');
select is((select results ? 'overview' from public.agent_tasks where id = :'id1'), false, 'and cannot write its result over the new worker''s task');
select is(public.agent_task_finish(:'id1', 'completed', '{"x":1}', null, null, :'w1') ->> 'reason', 'stale_worker', 'nor finish it');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', '{"id":"overview","ok":true}', 'overview', '{"n":1}', 'x', :'w1b') ->> 'stop', 'false', 'the new worker proceeds');
select is((select results -> 'overview' ->> 'n' from public.agent_tasks where id = :'id1'), '1', 'with its own result');

-- ── 2. cancel while running: the worker finishing afterwards must not complete it ──
select tests.new_task(:'biz_a') as id2 \gset
select worker_id as w2 from public.agent_tasks where id = :'id2' \gset
select count(*) as done0 from public.agent_activity where action = 'agent_task_completed' \gset
select is(public.agent_task_control(:'id2', 'cancel') ->> 'running', 'true', 'cancel while running is a request');
select is(public.agent_task_finish(:'id2', 'completed', '{"outcome":{"text":"done"}}', null, null, :'w2') ->> 'reason', 'cancel_requested', 'finish after a cancel request is not applied as completed');
select is((select status from public.agent_tasks where id = :'id2'), 'cancelled', 'the task is cancelled');
select is((select completed_at is not null and control = 'none' and worker_id is null from public.agent_tasks where id = :'id2'), true, 'closed, flag cleared, no worker');
select is((select results ? 'outcome' from public.agent_tasks where id = :'id2'), false, 'the discarded output is not stored');
select is((select count(*) from public.agent_activity where action = 'agent_task_completed'), :'done0'::bigint, 'and no completion is audited');
select is(public.agent_task_finish(:'id2', 'completed', '{"x":1}', null, null, :'w2') ->> 'reason', 'final', 'a repeated finish stays refused');

-- a failure reported after a cancel request is also a cancellation
select tests.new_task(:'biz_a') as id3 \gset
select worker_id as w3 from public.agent_tasks where id = :'id3' \gset
select public.agent_task_control(:'id3', 'cancel');
select is(public.agent_task_finish(:'id3', 'failed', null, '{"code":"tool_x"}', null, :'w3') ->> 'status', 'cancelled', 'cancel wins over failure');
select is((select error is null from public.agent_tasks where id = :'id3'), true, 'and no error is recorded');

-- a pause request does not throw a finished result away
select tests.new_task(:'biz_a') as id4 \gset
select worker_id as w4 from public.agent_tasks where id = :'id4' \gset
select public.agent_task_control(:'id4', 'pause');
select is(public.agent_task_finish(:'id4', 'completed', '{"outcome":{"text":"done"}}', null, null, :'w4') ->> 'applied', 'true', 'a task that is already done completes despite a pending pause');
select is((select status || control from public.agent_tasks where id = :'id4'), 'completednone', 'and the pause flag is cleared');

-- ── 3. resume / cancel races ─────────────────────────────────────────────
-- a cancel requested while the worker was dying is honoured by the next claim, not cleared
select tests.new_task(:'biz_a') as id5 \gset
select public.agent_task_control(:'id5', 'cancel');
select tests.lapse(:'id5');
select is(public.agent_task_claim(:'id5') ->> 'status', 'cancelled', 'claiming an interrupted task with a pending cancel cancels it');
select is((select worker_id is null and control = 'none' and completed_at is not null from public.agent_tasks where id = :'id5'), true, 'no new worker is issued; the task is closed');
select is(public.agent_task_claim(:'id5') is null, true, 'it cannot then be claimed');

select tests.new_task(:'biz_a') as id6 \gset
select public.agent_task_control(:'id6', 'pause');
select tests.lapse(:'id6');
select is(public.agent_task_claim(:'id6') ->> 'status', 'paused', 'a pending pause is honoured by the claim too');
select is(((public.agent_task_claim(:'id6') -> 'worker_id') is null), true, 'a stopped claim hands out no token');

-- cancel is never downgraded or cleared by pause / resume
select tests.new_task(:'biz_a') as id7 \gset
select worker_id as w7 from public.agent_tasks where id = :'id7' \gset
select public.agent_task_control(:'id7', 'cancel');
select is(public.agent_task_control(:'id7', 'pause') ->> 'reason', 'cancel_pending', 'pause cannot downgrade a pending cancel');
select is(public.agent_task_control(:'id7', 'resume') ->> 'reason', 'cancel_pending', 'resume cannot clear a pending cancel');
select is((select control from public.agent_tasks where id = :'id7'), 'cancel', 'the cancel is still pending');
select is(public.agent_task_checkpoint(:'id7', 'retrieving', 'overview', null, null, null, null, :'w7') ->> 'status', 'cancelled', 'and takes effect at the next checkpoint');

-- resume withdraws a pause that has not taken effect yet; cancel can still replace a pause
select tests.new_task(:'biz_a') as id8 \gset
select worker_id as w8 from public.agent_tasks where id = :'id8' \gset
select public.agent_task_control(:'id8', 'pause');
select is(public.agent_task_control(:'id8', 'resume') ->> 'applied', 'true', 'resume withdraws a pending pause');
select is(public.agent_task_checkpoint(:'id8', 'retrieving', 'overview', null, null, null, null, :'w8') ->> 'stop', 'false', 'so the task keeps running');
select public.agent_task_control(:'id8', 'pause');
select public.agent_task_control(:'id8', 'cancel');
select is((select control from public.agent_tasks where id = :'id8'), 'cancel', 'cancel replaces a pending pause');

-- ── 4. instruction versions and concurrent revisions ─────────────────────
select tests.new_task(:'biz_a') as id9 \gset
select worker_id as w9 from public.agent_tasks where id = :'id9' \gset
select is((select instruction_version from public.agent_tasks where id = :'id9'), 1, 'instructions start at version 1');
select is(public.agent_task_checkpoint(:'id9', 'retrieving', 'overview', null, null, null, null, :'w9', 1) ->> 'stop', 'false', 'a worker on the current version proceeds');
select is(public.agent_task_checkpoint(:'id9', 'retrieving', 'overview', null, null, null, null, :'w9', 2) ->> 'reason', 'superseded', 'a worker that claims a different version is stopped');
select is(public.agent_task_revise(:'id9', 2) ->> 'reason', 'version_conflict', 'a revision based on the wrong version is refused');
select is(public.agent_task_revise(:'id9', 1, 'add_filter') ->> 'applied', 'true', 'a revision based on the current version applies');
select is(public.agent_task_revise(:'id9', 1, 'other_change') ->> 'reason', 'version_conflict', 'a second revision from the same starting point loses');
select is((select instruction_version from public.agent_tasks where id = :'id9'), 2, 'exactly one revision applied');
select is((select jsonb_array_length(instruction_log) from public.agent_tasks where id = :'id9'), 2, 'the log has the creation and the one revision');
select is((select instruction_log -> 1 ->> 'code' from public.agent_tasks where id = :'id9'), 'add_filter', 'with its code');
select is(public.agent_task_checkpoint(:'id9', 'retrieving', 'overview', null, null, null, null, :'w9', 1) ->> 'reason', 'stale_worker', 'the worker that was running is fenced out by the revision');
select is((select status from public.agent_tasks where id = :'id9'), 'queued', 'and the task waits to be re-claimed under the new instructions');
select public.agent_task_claim(:'id9');
select worker_id as w9b from public.agent_tasks where id = :'id9' \gset
select is(public.agent_task_checkpoint(:'id9', 'retrieving', 'overview', null, null, null, null, :'w9b', 1) ->> 'reason', 'superseded', 'the new worker must run the new version, not the old one');
select is(public.agent_task_checkpoint(:'id9', 'retrieving', 'overview', null, null, null, null, :'w9b', 2) ->> 'stop', 'false', 'and does');
select is(public.agent_task_finish(:'id9', 'completed', '{"x":1}', null, null, :'w9b', 1) ->> 'reason', 'superseded', 'finish under an old version is refused too');

-- a paused task stays paused when revised; a finished one cannot be revised; the log is bounded
select tests.new_task(:'biz_a') as id10 \gset
select public.agent_task_control(:'id10', 'pause') ;
select tests.lapse(:'id10');
select public.agent_task_control(:'id10', 'pause');
select is((select status from public.agent_tasks where id = :'id10'), 'paused', 'precondition: paused');
select is(public.agent_task_revise(:'id10', 1) ->> 'applied', 'true', 'a paused task can be revised');
select is((select status from public.agent_tasks where id = :'id10'), 'paused', 'and stays paused');
select is(public.agent_task_revise(:'id2', 1) ->> 'reason', 'already_finished', 'a finished task cannot be revised');
select public.agent_task_revise(:'id10', v) from generate_series(2, 30) as v;
select is((select instruction_version from public.agent_tasks where id = :'id10'), 31, 'versions keep counting');
select is((select jsonb_array_length(instruction_log) from public.agent_tasks where id = :'id10'), 20, 'the log keeps only the latest 20');
select is((select instruction_log -> -1 ->> 'v' from public.agent_tasks where id = :'id10'), '31', 'ending with the newest');
select is(tests.err_hint(format($q$select public.agent_task_revise(%L, 1, 'Bad Code')$q$, :'id10')), 'invalid_revision', 'revision codes are validated');

-- ── 5. status transitions are enforced by the database ───────────────────
select tests.logout();
select is(tests.err_hint(format($q$update public.agent_tasks set status = 'executing' where id = %L$q$, :'id2')), 'invalid_transition', 'a cancelled task cannot be reopened');
select is(tests.err_hint(format($q$update public.agent_tasks set status = 'executing' where id = %L$q$, :'id4')), 'invalid_transition', 'nor a completed one');
select is(tests.err_hint(format($q$update public.agent_tasks set status = 'executing' where id = %L$q$, :'id10')), 'invalid_transition', 'a paused task must go through the queue');
select is(tests.err_hint(format($q$update public.agent_tasks set status = 'received' where id = %L$q$, :'id1')), 'invalid_transition', 'nothing goes back to received');
select is(tests.err_hint(format($q$update public.agent_tasks set results = '{"x":1}' where id = %L$q$, :'id4')), 'task_final', 'a finished task''s results cannot be rewritten');
select is(tests.err_hint(format($q$update public.agent_tasks set seq = 1 where id = %L$q$, :'id1')), 'stale_update', 'the sequence number cannot go backwards');
select is(tests.err_hint(format($q$update public.agent_tasks set instruction_version = 1 where id = %L$q$, :'id9')), 'stale_update', 'nor the instruction version');
select is(tests.err_hint(format($q$update public.agent_tasks set status = 'queued', lease_until = null where id = %L$q$, :'id1')), 'ok', 'an active task may be re-queued');
select ok(private.task_transition_ok('retrieving', 'completed') and not private.task_transition_ok('queued', 'executing') and private.task_transition_ok('paused', 'queued'), 'the transition table reads as documented');

-- ── 6. no leaks, isolation, grants ───────────────────────────────────────
select tests.login_as(:'user_a');
select is(public.agent_task_start(:'biz_a', (select client_task_id from public.agent_tasks where id = :'id1'), null, 'x', 'period_summary', '{}', '[]') -> 'task' ? 'worker_id', false,
  'a replayed start does not hand out a worker token');
select is((public.agent_task_control(:'id1', 'pause') -> 'task') ? 'worker_id', false, 'control results do not carry the token');
select tests.login_as(:'user_b');
select is(tests.err_hint(format($q$select public.agent_task_revise(%L, 1)$q$, :'id9')), 'task_not_found', 'another user cannot revise the task');
select is(tests.err_hint(format($q$select public.agent_task_claim(%L)$q$, :'id9')), 'task_not_found', 'nor claim it');
select tests.login_anon();
select throws_ok(format($q$select public.agent_task_revise(%L, 1)$q$, :'id9'), '42501', null, 'anonymous callers cannot revise');
select throws_ok(format($q$select public.agent_task_checkpoint(%L, 'retrieving', null)$q$, :'id9'), '42501', null, 'nor checkpoint');

select * from finish();
rollback;
