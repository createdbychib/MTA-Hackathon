-- ═════════════════════════════════════════════════════════════════════════
-- Muyiwa turn idempotency (pgTAP): claim → complete/fail → replay/retry,
-- per-user isolation, ownership checks, no direct writes.
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b
\set turn_1 11111111-1111-4111-8111-111111111111
\set turn_2 22222222-2222-4222-8222-222222222222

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

insert into auth.users (id, email) values (:'user_a', 'a@example.test'), (:'user_b', 'b@example.test');

select tests.login_as(:'user_a');
select public.create_business('Ade', 'Ade Provisions', null) as biz_a \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_a', :'user_a');
select id as conv_a from public.assistant_conversations \gset

select tests.login_as(:'user_b');
select public.create_business('Bola', 'Bola Fabrics', null) as biz_b \gset
insert into public.assistant_conversations (business_id, user_id) values (:'biz_b', :'user_b');
select id as conv_b from public.assistant_conversations where user_id = :'user_b' \gset

-- ═══ First claim → new; duplicate while in flight → processing ═══════════
select tests.login_as(:'user_a');
select is(public.assistant_claim_turn(:'turn_1', :'conv_a', 'voice') ->> 'state', 'new', 'first submission of a turn is new');
select is(public.assistant_claim_turn(:'turn_1', :'conv_a', 'voice') ->> 'state', 'processing', 'duplicate while in flight is refused (processing)');
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'voice')$$, :'turn_2', :'conv_a')), 'turn_busy',
  'one task at a time: a second turn is refused while the first is in progress');
select is((select business_id from public.assistant_turns where client_turn_id = :'turn_1'), :'biz_a'::uuid,
  'business comes from the conversation, not the caller');

-- ═══ Complete → replay ═══════════════════════════════════════════════════
select lives_ok(format($$select public.assistant_complete_turn(%L, 'completed', '{"conversation_id":"%s","message_ids":["x"],"navigate":null}')$$, :'turn_1', :'conv_a'),
  'owner completes the turn');
select is((public.assistant_claim_turn(:'turn_2', :'conv_a', 'voice') ->> 'recent_count')::int, 2, 'recent_count counts this user''s turns in the last minute');
select is(public.assistant_claim_turn(:'turn_1', :'conv_a', 'voice') ->> 'state', 'completed', 'duplicate after completion → completed');
select is(public.assistant_claim_turn(:'turn_1', :'conv_a', 'voice') -> 'response' -> 'message_ids' ->> 0, 'x', 'completed claim returns the stored result');
select is(tests.err_hint(format($$select public.assistant_complete_turn(%L, 'failed')$$, :'turn_1')), 'turn_not_processing',
  'a completed turn cannot be changed');

-- ═══ Failure → explicit retry ═══════════════════════════════════════════
select lives_ok(format($$select public.assistant_complete_turn(%L, 'failed')$$, :'turn_2'), 'turn can be marked failed');
select is((select response from public.assistant_turns where client_turn_id = :'turn_2'), null, 'failed turn stores no response');
select is(public.assistant_claim_turn(:'turn_2', :'conv_a', 'voice') ->> 'state', 'retry', 'failed turn can be retried with the same id');
select is((select attempts from public.assistant_turns where client_turn_id = :'turn_2'), 2, 'attempts are counted');
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'text')$$, :'turn_2', :'conv_a')), 'turn_mismatch',
  'same id with a different kind is refused');

-- Stalled processing (e.g. crashed function) can be reclaimed after 90 s
reset role;
update public.assistant_turns set updated_at = clock_timestamp() - interval '2 minutes' where client_turn_id = :'turn_2';
select tests.login_as(:'user_a');
select is(public.assistant_claim_turn(:'turn_2', :'conv_a', 'voice') ->> 'state', 'retry', 'stalled processing turn can be reclaimed');

-- Attempt cap
reset role;
update public.assistant_turns set attempts = 10, status = 'failed' where client_turn_id = :'turn_2';
select tests.login_as(:'user_a');
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'voice')$$, :'turn_2', :'conv_a')), 'turn_attempts_exceeded',
  'at most 10 attempts per turn');

-- ═══ Validation ══════════════════════════════════════════════════════════
select is(tests.err_hint(format($$select public.assistant_complete_turn(%L, 'done')$$, :'turn_1')), 'invalid_status', 'unknown status refused');
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'video')$$, gen_random_uuid(), :'conv_a')), 'invalid_turn', 'unknown kind refused');
select is(tests.err_hint(format($$select public.assistant_complete_turn(%L, 'completed', '[1,2]')$$, gen_random_uuid())), 'invalid_response', 'response must be an object');

-- ═══ Isolation ═══════════════════════════════════════════════════════════
select tests.login_as(:'user_b');
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'voice')$$, gen_random_uuid(), :'conv_a')), 'conversation_not_found',
  'B cannot claim a turn in A''s conversation');
select is(public.assistant_claim_turn(:'turn_1', :'conv_b', 'voice') ->> 'state', 'new', 'turn ids are per user: B''s turn_1 is a different turn');
select is((select count(*)::int from public.assistant_turns), 1, 'B sees only B''s own turns');
select is(tests.err_hint(format($$select public.assistant_complete_turn(%L, 'failed')$$, :'turn_2')), 'turn_not_processing',
  'B cannot complete A''s turn');
select throws_ok(format($$insert into public.assistant_turns (user_id, client_turn_id, business_id, conversation_id, kind)
  values (%L, gen_random_uuid(), %L, %L, 'voice')$$, :'user_b', :'biz_b', :'conv_b'), '42501', null, 'no direct inserts');
select throws_ok(format($$update public.assistant_turns set status = 'completed' where user_id = %L$$, :'user_b'), '42501', null, 'no direct updates');

select tests.login_anon();
select is(tests.err_hint(format($$select public.assistant_claim_turn(%L, %L, 'voice')$$, gen_random_uuid(), :'conv_a')), 'sqlstate:42501',
  'anon cannot claim turns');
select throws_ok('select * from public.assistant_turns', '42501', null, 'anon cannot read turns');

reset role;
select is((select count(*)::int from pg_tables where schemaname = 'public' and tablename = 'assistant_turns' and rowsecurity), 1,
  'RLS enabled on assistant_turns');
select hasnt_column('public', 'assistant_turns', 'transcript', 'no transcript column (privacy)');
select hasnt_column('public', 'assistant_turns', 'audio', 'no audio column (privacy)');

select * from finish();
rollback;
