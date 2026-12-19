-- ═════════════════════════════════════════════════════════════════════════
-- Memory, history and interpreter (migration 17): memory notes are private to their
-- owner, history lists only the caller's conversations, preferences stay own-row.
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



-- A's conversations: one assistant, one interpreter session
select tests.login_as(:'user_a');
insert into public.assistant_conversations (business_id, user_id, title) values (:'biz_a', :'user_a', 'Rice talk') returning id as conv_a \gset
insert into public.assistant_conversations (business_id, user_id, title, mode) values (:'biz_a', :'user_a', 'Counter', 'interpreter');
select tests.login_as(:'user_b');
insert into public.assistant_conversations (business_id, user_id, title) values (:'biz_b', :'user_b', 'B private chat');

select tests.login_as(:'user_a');
select is(jsonb_array_length(public.list_conversations(:'biz_a', 20)), 2, 'A sees both of A''s conversations');
select is((select count(*)::int from jsonb_array_elements(public.list_conversations(:'biz_a', 20)) c where c ->> 'mode' = 'interpreter'), 1, 'one is marked interpreter');
select is((select count(*)::int from jsonb_array_elements(public.list_conversations(:'biz_a', 20)) c where c ->> 'title' = 'B private chat'), 0, 'B''s conversation never appears');
select is(jsonb_array_length(public.list_conversations(:'biz_b', 20)), 0, 'A cannot list B''s business (RLS)');

-- memory notes: own rows only
insert into public.assistant_memories (business_id, user_id, kind, subject, body) values (:'biz_a', :'user_a', 'note', 'supplier', 'Alhaji Musa delivers on Tuesdays');
select is((select count(*)::int from public.assistant_memories), 1, 'A reads their note');
select throws_ok(format($q$insert into public.assistant_memories (business_id, user_id, kind, subject, body) values (%L, %L, 'note', 'x', 'y')$q$, :'biz_b', :'user_a'), '42501', null, 'A cannot write a note into B''s business');
select throws_ok(format($q$insert into public.assistant_memories (business_id, user_id, kind, subject, body) values (%L, %L, 'note', 'x', 'y')$q$, :'biz_a', :'user_b'), '42501', null, 'nor as another user');
select tests.login_as(:'user_b');
select is((select count(*)::int from public.assistant_memories), 0, 'B sees none of A''s notes');
with d as (delete from public.assistant_memories returning 1) select is((select count(*)::int from d), 0, 'B deletes nothing of A''s');
select tests.login_anon();
select throws_ok($q$select count(*) from public.assistant_memories$q$, '42501', null, 'anonymous cannot read notes');
select throws_ok(format($q$select public.list_conversations(%L, 5)$q$, :'biz_a'), '42501', null, 'nor list conversations');

-- preferences: the new columns are own-row and bounded
select tests.login_as(:'user_a');
insert into public.user_preferences (user_id) values (:'user_a');
update public.user_preferences set auto_save = false, interaction_mode = 'text', interpreter_direction = 'yo_en', business_context = 'Rice and beans, Ilorin market';
select is((select auto_save from public.user_preferences), false, 'A can switch auto-save off');
select throws_ok($q$update public.user_preferences set interaction_mode = 'root'$q$, '23514', null, 'unknown interaction mode refused');
select throws_ok($q$update public.user_preferences set business_context = repeat('x', 401)$q$, '23514', null, 'business context is bounded');
select tests.login_as(:'user_b');
select is((select count(*)::int from public.user_preferences), 0, 'B cannot see A''s preferences');
select tests.login_as(:'user_a');
select lives_ok($q$select 1$q$, 'still alive');

select * from finish();
rollback;
