-- ═════════════════════════════════════════════════════════════════════════
-- Agent tasks (migration 13): ownership, idempotency, checkpoints, pause /
-- resume / cancel semantics, queueing, recovery after interruption, audit.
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
\set t1 11111111-0000-4000-8000-000000000001
\set t2 11111111-0000-4000-8000-000000000002
\set t3 11111111-0000-4000-8000-000000000003

-- ── start ────────────────────────────────────────────────────────────────
select public.agent_task_start(:'biz_a', :'t1', null, 'how did I do this week?', 'period_summary', '{"period":"this_week"}', :'plan') ->> 'replayed' as r1 \gset
select is(:'r1'::text, 'false'::text, 'start creates the task');
select is((select status from public.agent_tasks where client_task_id = :'t1'), 'planning', 'a new task starts in planning');
select is((select jsonb_array_length(plan) from public.agent_tasks where client_task_id = :'t1'), 2, 'the plan is stored');
select id as id1 from public.agent_tasks where client_task_id = :'t1' \gset
select worker_id as w1 from public.agent_tasks where id = :'id1' \gset
select isnt(:'w1'::text, '', 'a task that starts running is given a worker token');

select is(public.agent_task_start(:'biz_a', :'t1', null, 'how did I do this week?', 'period_summary', '{"period":"this_week"}', :'plan') ->> 'replayed', 'true',
  'the same client_task_id replays instead of creating a second task');
select is((select count(*)::int from public.agent_tasks), 1, 'still one task after the replay');

select is(tests.err_hint(format($q$select public.agent_task_start(%L, %L, null, 'x', 'drop_table', '{}', '[]')$q$, :'biz_a', gen_random_uuid())),
  'sqlstate:23514', 'an unknown task kind is rejected by the database');
select is(tests.err_hint(format($q$select public.agent_task_start(%L, %L, null, 'x', 'period_summary', '{}', '[]')$q$, :'biz_b', gen_random_uuid())),
  'forbidden', 'cannot start a task in a business you do not belong to');

-- ── checkpoints ──────────────────────────────────────────────────────────
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', '{"id":"overview","ok":true}', 'overview', '{"revenue_kobo":1000}', 'step_started', :'w1') ->> 'stop', 'false',
  'a checkpoint continues when nothing asked to stop');
select is((select status from public.agent_tasks where id = :'id1'), 'retrieving', 'status follows the checkpoint');
select is((select results -> 'overview' ->> 'revenue_kobo' from public.agent_tasks where id = :'id1'), '1000', 'the step result is stored');
select public.agent_task_checkpoint(:'id1', 'retrieving', 'overview', '{"id":"overview","ok":true}', null, null, null, :'w1');
select is((select jsonb_array_length(steps_done) from public.agent_tasks where id = :'id1'), 1, 'recording the same finished step twice does not duplicate it');
select is(tests.err_hint(format($q$select public.agent_task_checkpoint(%L, 'completed', null)$q$, :'id1')), 'invalid_checkpoint', 'a checkpoint cannot jump to a final status');

-- ── pause at a checkpoint (task is running: live lease) ──────────────────
select is(public.agent_task_control(:'id1', 'pause') ->> 'running', 'true', 'pausing a running task is a request');
select is((select control from public.agent_tasks where id = :'id1'), 'pause', 'the flag is set');
select is((select status from public.agent_tasks where id = :'id1'), 'retrieving', 'the task keeps running until its next checkpoint');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'series', null, null, null, null, :'w1') ->> 'stop', 'true', 'the next checkpoint stops');
select is((select status from public.agent_tasks where id = :'id1'), 'paused', 'and the task is paused');
select is((select jsonb_array_length(steps_done) from public.agent_tasks where id = :'id1'), 1, 'finished steps are kept while paused');

-- ── resume then claim: skips finished steps (they are in steps_done) ─────
select is(public.agent_task_control(:'id1', 'resume') ->> 'applied', 'true', 'resume works on a paused task');
select is((select status from public.agent_tasks where id = :'id1'), 'queued', 'a resumed task waits to be claimed');
select is((public.agent_task_claim(:'id1') ->> 'status'), 'planning', 'claiming gives it a fresh lease');
select worker_id as w1 from public.agent_tasks where id = :'id1' \gset

select is((public.agent_task_claim(:'id1')) is null, true, 'a task that is already running cannot be claimed twice');
select is((select jsonb_array_length(steps_done) from public.agent_tasks where id = :'id1'), 1, 'the finished step survives the resume');
select is(public.agent_task_control(:'id1', 'resume') ->> 'reason', 'not_paused', 'resuming a task that is not paused is refused');

-- ── interrupted task (lease expired) can be recovered ────────────────────
select tests.logout();
update public.agent_tasks set lease_until = now() - interval '5 minutes', status = 'retrieving' where id = :'id1';
select tests.login_as(:'user_a');
select is(public.agent_task_claim(:'id1') ->> 'status', 'planning', 'an interrupted task is recovered by claiming it');
select worker_id as w1 from public.agent_tasks where id = :'id1' \gset

select is((select events -> -1 ->> 'code' from public.agent_tasks where id = :'id1'), 'recovered', 'recovery is recorded in the event log');

-- ── cancel ───────────────────────────────────────────────────────────────
select is(public.agent_task_control(:'id1', 'cancel') ->> 'running', 'true', 'cancelling a running task is a request');
select is(public.agent_task_checkpoint(:'id1', 'retrieving', 'series', null, null, null, null, :'w1') ->> 'status', 'cancelled', 'the next checkpoint cancels it');
select is((select completed_at is not null from public.agent_tasks where id = :'id1'), true, 'cancelled tasks are closed');
select is(public.agent_task_finish(:'id1', 'completed', '{"x":1}', null, null, :'w1') ->> 'status', 'cancelled', 'a cancelled task cannot be completed afterwards');
select is(public.agent_task_control(:'id1', 'pause') ->> 'reason', 'already_finished', 'a finished task cannot be paused');
select is(public.agent_task_claim(:'id1') is null, true, 'a cancelled task cannot be claimed');

-- ── cancel an idle (queued) task takes effect immediately ────────────────
select public.agent_task_start(:'biz_a', :'t2', null, 'also show top debtors', 'top_debtors', '{}', '[]', true, :'id1');
select id as id2 from public.agent_tasks where client_task_id = :'t2' \gset
select is((select status from public.agent_tasks where id = :'id2'), 'queued', 'a queued task waits');
select is(public.agent_task_claim(:'id2') is null, false, 'it may run once the task it was queued behind has finished (cancelled counts)');
select worker_id as w2 from public.agent_tasks where id = :'id2' \gset

select public.agent_task_control(:'id2', 'pause');
select public.agent_task_checkpoint(:'id2', 'retrieving', 'overview', null, null, null, null, :'w2');
select is((select status from public.agent_tasks where id = :'id2'), 'paused', 'pause is honoured at the checkpoint');

-- queue ordering: a task queued behind an active one cannot be claimed
select public.agent_task_start(:'biz_a', :'t3', null, 'then restock list', 'restock_list', '{}', '[]', true, :'id2');
select id as id3 from public.agent_tasks where client_task_id = :'t3' \gset
select is(public.agent_task_claim(:'id3') is null, true, 'a queued task waits while the one before it is still active');

-- ── finish ───────────────────────────────────────────────────────────────
select public.agent_task_control(:'id2', 'resume');
select public.agent_task_claim(:'id2');
select worker_id as w2 from public.agent_tasks where id = :'id2' \gset
select is(public.agent_task_finish(:'id2', 'completed', '{"answer":{"ok":true}}', null, '{"ms":120}', :'w2') ->> 'status', 'completed', 'a running task completes');
select is((select results -> 'answer' ->> 'ok' from public.agent_tasks where id = :'id2'), 'true', 'final results are merged');
select is((select metrics ->> 'ms' from public.agent_tasks where id = :'id2'), '120', 'metrics are stored');
select is(public.agent_task_claim(:'id3') is null, false, 'the queued task can run once the one before it has finished');

-- ── a stop requested while a step was finishing still records that step ──
\set t4 11111111-0000-4000-8000-000000000004
select public.agent_task_start(:'biz_a', :'t4', null, 'x', 'restock_list', '{}', '[]');
select id as id4 from public.agent_tasks where client_task_id = :'t4' \gset
select worker_id as w4 from public.agent_tasks where id = :'id4' \gset
select public.agent_task_control(:'id4', 'pause');
select is(public.agent_task_checkpoint(:'id4', 'retrieving', 'inventory', '{"id":"inventory","ok":true}', 'inventory', '{"n":1}', 'step_done', :'w4') ->> 'stop', 'true',
  'a checkpoint that finds a pause request stops');
select is((select jsonb_array_length(steps_done) from public.agent_tasks where id = :'id4'), 1, 'and still records the step that had just finished');
select is((select results -> 'inventory' ->> 'n' from public.agent_tasks where id = :'id4'), '1', 'with its result');

-- ── isolation ────────────────────────────────────────────────────────────
select tests.login_as(:'user_b');
select is((select count(*)::int from public.agent_tasks), 0, 'another user sees no tasks');
select is(tests.err_hint(format($q$select public.agent_task_control(%L, 'cancel')$q$, :'id2')), 'task_not_found', 'another user cannot control the task');
select is(tests.err_hint(format($q$select public.agent_task_checkpoint(%L, 'retrieving', null)$q$, :'id2')), 'task_not_found', 'another user cannot checkpoint the task');
select is(tests.err_hint(format($q$select public.agent_task_finish(%L, 'failed')$q$, :'id2')), 'task_not_found', 'another user cannot finish the task');
select is(tests.err_hint(format($q$select public.agent_task_start(%L, %L, null, 'x', 'top_debtors', '{}', '[]', true, %L)$q$, :'biz_b', gen_random_uuid(), :'id2')),
  'task_not_found', 'cannot queue behind someone else''s task');

-- ── no direct writes, no anonymous access ────────────────────────────────
select tests.login_as(:'user_a');
select throws_ok(format($q$update public.agent_tasks set status = 'completed' where id = %L$q$, :'id3'), '42501', null, 'direct updates are denied');
select throws_ok(format($q$insert into public.agent_tasks (user_id, business_id, client_task_id, request, kind) values (%L, %L, gen_random_uuid(), 'x', 'top_debtors')$q$, :'user_a', :'biz_a'),
  '42501', null, 'direct inserts are denied');
select throws_ok(format($q$delete from public.agent_tasks where id = %L$q$, :'id3'), '42501', null, 'direct deletes are denied');
select tests.login_anon();
select throws_ok(format($q$select public.agent_task_control(%L, 'cancel')$q$, :'id3'), '42501', null, 'anonymous callers cannot control tasks');
select throws_ok($q$select * from public.agent_tasks$q$, '42501', null, 'anonymous callers cannot read tasks');

-- ── limits and audit ─────────────────────────────────────────────────────
select tests.login_as(:'user_a');
select public.agent_task_start(:'biz_a', gen_random_uuid(), null, 'x', 'top_debtors', '{}', '[]', true) from generate_series(1, 4);
select is(tests.err_hint(format($q$select public.agent_task_start(%L, %L, null, 'x', 'top_debtors', '{}', '[]', true)$q$, :'biz_a', gen_random_uuid())),
  'too_many_tasks', 'at most 5 tasks may be waiting at once');
select tests.logout();
select ok((select count(*) from public.agent_activity where action = 'agent_task_started') >= 1, 'starting a task is audited');
select ok((select count(*) from public.agent_activity where action = 'agent_task_cancelled') >= 1, 'cancelling a task is audited');
select ok((select count(*) from public.agent_activity where action = 'agent_task_completed') = 1, 'completing a task is audited');

select * from finish();
rollback;
