-- ═════════════════════════════════════════════════════════════════════════
-- Muyiwa task progress (migration 9): ordered events on the turn row,
-- dedupe, validation, final stages, private Realtime broadcast per user.
-- Uses the realtime.* stand-in from scripts/db/supabase-shim.sql.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b
\set turn_1 11111111-1111-4111-8111-111111111111
\set turn_2 22222222-2222-4222-8222-222222222222
\set turn_3 33333333-3333-4333-8333-333333333333

create schema tests;
create function tests.login_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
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
grant usage on schema tests to authenticated;
grant execute on all functions in schema tests to authenticated;

insert into auth.users (id, email) values (:'user_a', 'a@example.test'), (:'user_b', 'b@example.test');
select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_a', :'user_a');
select id as conv_a from public.assistant_conversations \gset
select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Fabrics', null) as biz_b \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_b', :'user_b');
select id as conv_b from public.assistant_conversations where user_id = :'user_b' \gset

reset role;
delete from realtime.messages;

-- ═══ Claim starts the log at `received` ═════════════════════════════════
select tests.login_as(:'user_a');
select public.assistant_claim_turn(:'turn_1', :'conv_a', 'voice');
select is((select stage from public.assistant_turns where client_turn_id = :'turn_1'), 'received', 'new task starts at received');
select is((select seq from public.assistant_turns where client_turn_id = :'turn_1'), 1, 'first event has seq 1');

-- ═══ Progress events ════════════════════════════════════════════════════
select is(public.assistant_turn_progress(:'turn_1', 'interpreting'), 2, 'interpreting → seq 2');
select is(public.assistant_turn_progress(:'turn_1', 'understood', 'record_sale', 'pcm'), 3, 'understood with intent + language → seq 3');
select is(public.assistant_turn_progress(:'turn_1', 'understood', 'record_sale', 'pcm'), 3, 'identical event is not written again');
select is(public.assistant_turn_progress(:'turn_1', 'resolving_entities', 'customer'), 4, 'resolving_entities → 4');
select is(public.assistant_turn_progress(:'turn_1', 'resolving_entities', 'matched'), 5, 'same stage with a new outcome is a new event');
select is(public.assistant_turn_progress(:'turn_1', 'preparing_action', 'sale'), 6, 'preparing_action → 6');
select is((select stage from public.assistant_turns where client_turn_id = :'turn_1'), 'preparing_action', 'row shows the current stage');
select is((select jsonb_array_length(events) from public.assistant_turns where client_turn_id = :'turn_1'), 6, 'six events in the log');
select is((select (events -> 2 ->> 'lang') from public.assistant_turns where client_turn_id = :'turn_1'), 'pcm', 'language travels with the event');
select ok((select bool_and((e ->> 'seq')::int = i) from public.assistant_turns, jsonb_array_elements(events) with ordinality as x(e, i)
            where client_turn_id = :'turn_1'), 'event seq numbers are 1..n with no gaps');

-- Validation: only known non-final stages, code-shaped details, known languages
select is(tests.err_hint(format($$select public.assistant_turn_progress(%L, 'completed')$$, :'turn_1')), 'invalid_progress', 'final stages only via complete');
select is(tests.err_hint(format($$select public.assistant_turn_progress(%L, 'dancing')$$, :'turn_1')), 'invalid_progress', 'unknown stage refused');
select is(tests.err_hint(format($$select public.assistant_turn_progress(%L, 'resolving_entities', 'Mama Tunde')$$, :'turn_1')), 'invalid_progress',
  'details are codes, never names or free text');
select is(tests.err_hint(format($$select public.assistant_turn_progress(%L, 'understood', null, 'fr')$$, :'turn_1')), 'invalid_progress', 'unknown language refused');

-- ═══ Final stage ════════════════════════════════════════════════════════
select lives_ok(format($$select public.assistant_complete_turn(%L, 'completed', '{"conversation_id":"%s","message_ids":[]}', 'awaiting_confirmation', 'sale')$$, :'turn_1', :'conv_a'),
  'complete with awaiting_confirmation');
select is((select stage from public.assistant_turns where client_turn_id = :'turn_1'), 'awaiting_confirmation', 'final stage stored');
select is((select status from public.assistant_turns where client_turn_id = :'turn_1'), 'completed', 'status completed');
select is((select seq from public.assistant_turns where client_turn_id = :'turn_1'), 7, 'final event appended');
select is(tests.err_hint(format($$select public.assistant_turn_progress(%L, 'interpreting')$$, :'turn_1')), 'turn_not_processing',
  'no progress after the task finished');

-- 3-argument calls (functions deployed before migration 9) still work
select public.assistant_claim_turn(:'turn_2', :'conv_a', 'text');
select lives_ok(format($$select public.assistant_complete_turn(%L, 'failed')$$, :'turn_2'), 'old 3-argument complete still works');
select is((select stage from public.assistant_turns where client_turn_id = :'turn_2'), 'failed', 'failed status → failed stage');

-- A failed turn can never be reported as anything but failed
select is(public.assistant_claim_turn(:'turn_2', :'conv_a', 'text') ->> 'state', 'retry', 'retry after failure');
select is((select stage from public.assistant_turns where client_turn_id = :'turn_2'), 'received', 'retry restarts at received');
select is((select (events -> 0 ->> 'seq')::int from public.assistant_turns where client_turn_id = :'turn_2'), 3,
  'retry continues the sequence (never reuses a seq)');
select is(tests.err_hint(format($$select public.assistant_complete_turn(%L, 'failed', null, 'completed')$$, :'turn_2')), 'invalid_progress',
  'failed status cannot claim a completed stage');
select lives_ok(format($$select public.assistant_complete_turn(%L, 'completed', null, 'cancelled')$$, :'turn_2'), 'cancelled final stage');

-- Decision tasks (Confirm/Cancel taps)
select is(public.assistant_claim_turn(:'turn_3', :'conv_a', 'decision') ->> 'state', 'new', 'decision tasks can be claimed');
select is(public.assistant_turn_progress(:'turn_3', 'executing_action', 'sale'), 2, 'executing_action recorded');
-- Event log is capped (23 progress + 1 final)
select public.assistant_turn_progress(:'turn_3', 'executing_action', 'x' || repeat('a', (i % 2) + 1)) from generate_series(1, 40) i;
select is((select jsonb_array_length(events) from public.assistant_turns where client_turn_id = :'turn_3'), 23, 'progress log capped at 23');
select lives_ok(format($$select public.assistant_complete_turn(%L, 'completed', null, 'completed', 'saved')$$, :'turn_3'), 'final event still fits');
select is((select jsonb_array_length(events) from public.assistant_turns where client_turn_id = :'turn_3'), 24, '24 events at most');

-- ═══ Broadcast ══════════════════════════════════════════════════════════
reset role;
select ok((select count(*) from realtime.messages where topic = 'muyiwa:' || :'user_a') >= 10, 'every change was broadcast to the owner topic');
select is((select count(*)::int from realtime.messages where topic <> 'muyiwa:' || :'user_a'), 0, 'nothing broadcast anywhere else');
select ok((select bool_and(private) from realtime.messages), 'broadcasts are private');
select ok((select bool_and(event = 'turn' and extension = 'broadcast') from realtime.messages), 'event name and extension');
select is((select count(*)::int from realtime.messages m where (m.payload ? 'response') or (m.payload ? 'business_id') or (m.payload ? 'user_id')),
  0, 'payload carries no response, business or user ids');
select is((select max((payload ->> 'seq')::int) from realtime.messages where payload ->> 'client_turn_id' = :'turn_1'), 7, 'last broadcast for turn 1 has the final seq');
select is((select payload ->> 'stage' from realtime.messages where payload ->> 'client_turn_id' = :'turn_1' order by id desc limit 1),
  'awaiting_confirmation', 'last broadcast carries the final stage');

-- Duplicate (deduped) progress produced no broadcast
select is((select count(*)::int from realtime.messages where payload ->> 'client_turn_id' = :'turn_1'), 7, 'one broadcast per real change (dedupe holds)');

-- A broadcast failure never breaks the turn
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void language plpgsql as $$ begin raise exception 'realtime down'; end $$;
select tests.login_as(:'user_b');
select is(public.assistant_claim_turn(gen_random_uuid(), :'conv_b', 'text') ->> 'state', 'new', 'turn still works when broadcasting fails');

-- ═══ Who can receive ════════════════════════════════════════════════════
reset role;
insert into realtime.messages (topic, extension, event, payload) values ('muyiwa:' || :'user_b', 'broadcast', 'turn', '{}');
select tests.login_as(:'user_a');
select set_config('realtime.topic', 'muyiwa:' || :'user_a', true);
select ok((select count(*) from realtime.messages) > 0, 'A can receive on A''s own topic');
select set_config('realtime.topic', 'muyiwa:' || :'user_b', true);
select is((select count(*)::int from realtime.messages), 0, 'A cannot join B''s topic');
select tests.login_as(:'user_b');
select set_config('realtime.topic', 'muyiwa:' || :'user_b', true);
select ok((select count(*) from realtime.messages) > 0, 'B receives on B''s topic');
reset role;
select is((select count(*)::int from pg_policies where schemaname = 'realtime' and tablename = 'messages' and cmd <> 'SELECT'), 0,
  'no policy lets clients send on task topics');

-- Clients still cannot write progress directly
select tests.login_as(:'user_a');
select throws_ok(format($$update public.assistant_turns set stage = 'completed' where client_turn_id = %L$$, :'turn_1'), '42501', null,
  'no direct stage updates');

select * from finish();
rollback;
