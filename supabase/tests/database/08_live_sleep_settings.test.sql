-- Migration 11: sleep / wake settings on user_preferences.
begin;
select plan(9);

select has_column('public', 'user_preferences', 'sleep_after', 'sleep_after exists');
select has_column('public', 'user_preferences', 'wake_sensitivity', 'wake_sensitivity exists');
select col_default_is('public', 'user_preferences', 'sleep_after', '5', 'default: sleep after 5 minutes');
select col_default_is('public', 'user_preferences', 'wake_sensitivity', 'balanced', 'default: balanced');

insert into auth.users (id, email) values ('11111111-aaaa-4000-8000-000000000011', 'sleep@test');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-aaaa-4000-8000-000000000011","role":"authenticated"}', true);
insert into public.user_preferences (user_id) values ('11111111-aaaa-4000-8000-000000000011');

select lives_ok($$ update public.user_preferences set sleep_after = 'never', wake_sensitivity = 'strict' $$, 'owner can set sleep/wake settings');
select throws_ok($$ update public.user_preferences set sleep_after = '3' $$, '23514', null, 'only the offered sleep times');
select throws_ok($$ update public.user_preferences set wake_sensitivity = 'max' $$, '23514', null, 'only the offered sensitivities');
select results_eq($$ select sleep_after, wake_sensitivity from public.user_preferences $$, $$ values ('never'::text, 'strict'::text) $$, 'values stored');

-- Another user sees nothing and changes nothing.
select set_config('request.jwt.claims', '{"sub":"22222222-aaaa-4000-8000-000000000022","role":"authenticated"}', true);
select is((select count(*)::int from public.user_preferences), 0, 'other users cannot see the row');

select * from finish();
rollback;
