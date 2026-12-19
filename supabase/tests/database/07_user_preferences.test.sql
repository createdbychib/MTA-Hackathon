-- Migration 10: user preferences are private to each user and validated.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-1010-4000-8000-00000000000a
\set user_b bbbbbbbb-1010-4000-8000-00000000000b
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
create function tests.rows_affected(p_sql text) returns int language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
create function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'none', true);
end $$;
grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

insert into auth.users (id, email) values (:'user_a', 'a-prefs@example.test'), (:'user_b', 'b-prefs@example.test');

-- A creates and reads their own row; defaults are sensible.
select tests.login_as(:'user_a');
select lives_ok($$ insert into public.user_preferences (user_id) values ('aaaaaaaa-1010-4000-8000-00000000000a') $$, 'A creates own preferences');
select is((select assistant_name from public.user_preferences), 'Muyiwa', 'default assistant name is Muyiwa');
select is((select ui_language || '/' || reply_language || '/' || voice_replies from public.user_preferences), 'en/auto/auto', 'defaults: English UI, auto reply language, auto voice');
select lives_ok($$ update public.user_preferences set assistant_name = 'Adaeze', ui_language = 'yo', reply_language = 'pcm', onboarding_completed = true $$, 'A renames the assistant and changes languages');
select is((select assistant_name from public.user_preferences), 'Adaeze', 'rename stored');

-- A cannot create or see B's row.
select throws_ok($$ insert into public.user_preferences (user_id) values ('bbbbbbbb-1010-4000-8000-00000000000b') $$, '42501', null, 'A cannot create B''s preferences');
select tests.logout();

select tests.login_as(:'user_b');
select is((select count(*)::int from public.user_preferences), 0, 'B sees no one else''s preferences');
select is(tests.rows_affected($$ update public.user_preferences set assistant_name = 'Hacked' $$), 0, 'B cannot update A''s preferences');
select is(tests.rows_affected($$ delete from public.user_preferences $$), 0, 'B cannot delete A''s preferences');
select lives_ok($$ insert into public.user_preferences (user_id, ui_language) values ('bbbbbbbb-1010-4000-8000-00000000000b', 'ha') $$, 'B creates own row');
-- user_id cannot be moved to another user
select throws_ok($$ update public.user_preferences set user_id = 'aaaaaaaa-1010-4000-8000-00000000000a' $$, '42501', null, 'user_id is not updatable');
-- validation
select throws_ok($$ update public.user_preferences set ui_language = 'fr' $$, '23514', null, 'unknown UI language rejected');
select throws_ok($$ update public.user_preferences set reply_language = 'ig' $$, '23514', null, 'reply language must be one Muyiwa can reply in');
select throws_ok($$ update public.user_preferences set assistant_name = '' $$, '23514', null, 'empty name rejected');
select throws_ok($$ update public.user_preferences set assistant_name = 'A very very long assistant name' $$, '23514', null, 'names over 24 characters rejected');
select throws_ok($$ update public.user_preferences set assistant_name = '<script>' $$, '23514', null, 'names must be letters, spaces and . '' -');
select lives_ok($$ update public.user_preferences set assistant_name = 'Ọláolúwa' $$, 'Yoruba letters with marks are accepted');
select throws_ok($$ update public.user_preferences set vad_profile = '[1,2]' $$, '23514', null, 'vad_profile must be an object');
select throws_ok($$ update public.user_preferences set vad_profile = jsonb_build_object('x', repeat('a', 5000)) $$, '23514', null, 'vad_profile size is bounded');
select tests.logout();

-- Anonymous users get nothing.
select tests.login_anon();
select throws_ok($$ select count(*) from public.user_preferences $$, '42501', null, 'anon cannot read preferences');
select tests.logout();

-- Deleting the auth user removes their preferences.
delete from auth.users where id = :'user_a';
select is((select count(*)::int from public.user_preferences where user_id = :'user_a'), 0, 'preferences are deleted with the user');

select * from finish();
rollback;
