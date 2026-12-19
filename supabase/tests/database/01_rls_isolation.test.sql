-- ═════════════════════════════════════════════════════════════════════════
-- MTA security tests (pgTAP). Two users, two businesses, real RLS.
-- Runs inside a transaction that is rolled back — leaves no data behind.
--   Local:    scripts/db/test-local.sh
--   Supabase: supabase test db   (local stack, requires Docker)
-- ═════════════════════════════════════════════════════════════════════════
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

\set user_a aaaaaaaa-0000-4000-8000-00000000000a
\set user_b bbbbbbbb-0000-4000-8000-00000000000b

-- ── Test helpers (rolled back with the transaction) ─────────────────────
create schema tests;
create function tests.login_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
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
-- Runs a statement as the current role and returns how many rows it changed.
create function tests.rows_affected(p_sql text) returns int language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

-- ── Sign-up: Supabase Auth inserts users; trigger must create profiles ───
insert into auth.users (id, email, raw_user_meta_data) values
  (:'user_a', 'ade@example.test',  '{"full_name":"Ade Signup"}'),
  (:'user_b', 'bola@example.test', '{"full_name":"Bola Signup"}');

select is((select count(*)::int from public.profiles where id in (:'user_a', :'user_b')), 2,
  'sign-up trigger creates one profile per new auth user');
select is((select full_name from public.profiles where id = :'user_a'), 'Ade Signup',
  'profile full_name is taken from sign-up metadata');

-- ═══ Onboarding ═════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select is((select count(*)::int from public.businesses), 0,
  'A: before onboarding, no business is visible');
select isnt(public.create_business('Ade Okafor', 'Ade Provisions', 'Provisions'), null,
  'A: create_business returns a business id');
select tests.logout();
select id as biz_a from public.businesses where owner_id = :'user_a' \gset

select tests.login_as(:'user_a');
select is(public.create_business('Ade Okafor', 'Duplicate Shop', null), :'biz_a'::uuid,
  'A: calling create_business again returns the SAME business (idempotent)');
select tests.logout();
select is((select count(*)::int from public.businesses where owner_id = :'user_a'), 1,
  'A: still exactly one business after a repeated onboarding call');
select is((select count(*)::int from public.business_members where user_id = :'user_a'), 1,
  'A: exactly one membership row after repeated onboarding');
select is((select full_name from public.profiles where id = :'user_a'), 'Ade Okafor',
  'onboarding updates the trader name on the profile');

select tests.login_as(:'user_b');
select isnt(public.create_business('Bola Ahmed', 'Bola Fabrics', null), null,
  'B: create_business returns a business id');
select tests.logout();
select id as biz_b from public.businesses where owner_id = :'user_b' \gset
select isnt(:'biz_a'::uuid, :'biz_b'::uuid, 'A and B have different businesses');

-- ═══ Profiles ═══════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select is((select count(*)::int from public.profiles), 1, 'A: sees exactly one profile');
select is((select id from public.profiles), :'user_a'::uuid, 'A: the visible profile is their own');
select is(tests.rows_affected(format(
  'update public.profiles set full_name = %L where id = %L', 'Hacked', :'user_b')), 0,
  'A: cannot modify B''s profile (0 rows)');
select is(tests.rows_affected(format(
  'update public.profiles set preferred_language = %L where id = %L', 'yo', :'user_a')), 1,
  'A: can update own profile');
select throws_ok(format('update public.profiles set id = %L where id = %L', :'user_b', :'user_a'),
  '42501', null, 'A: cannot change profile id (column not updatable)');
select throws_ok(format('insert into public.profiles (id, full_name) values (%L, %L)', gen_random_uuid(), 'x'),
  '42501', null, 'A: cannot insert profiles directly');
select throws_ok(format('update public.profiles set preferred_language = %L where id = %L', 'fr', :'user_a'),
  '23514', null, 'A: invalid preferred_language rejected by CHECK');

select tests.login_as(:'user_b');
select is((select id from public.profiles), :'user_b'::uuid, 'B: sees only their own profile');
select tests.logout();
select is((select full_name from public.profiles where id = :'user_b'), 'Bola Ahmed',
  'B''s profile is unchanged after A''s attempt');

-- ═══ Businesses & membership ════════════════════════════════════════════
select tests.login_as(:'user_a');
select results_eq('select id from public.businesses', format('values (%L::uuid)', :'biz_a'),
  'A: sees only their own business');
select is_empty(format('select 1 from public.businesses where id = %L', :'biz_b'),
  'A: cannot read B''s business by id');
select is(tests.rows_affected(format(
  'update public.businesses set business_name = %L where id = %L', 'Taken over', :'biz_b')), 0,
  'A: cannot rename B''s business');
select is(tests.rows_affected(format(
  'update public.businesses set business_name = %L where id = %L', 'Ade Provisions & Sons', :'biz_a')), 1,
  'A: owner can rename own business');
select throws_ok(format('update public.businesses set owner_id = %L where id = %L', :'user_a', :'biz_b'),
  '42501', null, 'A: cannot change owner_id (column not updatable)');
select throws_ok(format('insert into public.businesses (owner_id, business_name) values (%L, %L)', :'user_a', 'Side shop'),
  '42501', null, 'A: cannot insert businesses directly (only via create_business)');
select throws_ok(format('delete from public.businesses where id = %L', :'biz_a'),
  '42501', null, 'A: cannot delete businesses');
select results_eq('select business_id, role from public.business_members',
  format('values (%L::uuid, %L::text)', :'biz_a', 'owner'),
  'A: sees only own membership (owner)');
select throws_ok(format('insert into public.business_members (business_id, user_id, role) values (%L, %L, %L)',
  :'biz_b', :'user_a', 'owner'), '42501', null, 'A: cannot add themselves to B''s business');
select throws_ok(format('update public.business_members set business_id = %L where user_id = %L', :'biz_b', :'user_a'),
  '42501', null, 'A: cannot move own membership to B''s business');
select throws_ok(format('update public.business_members set role = %L where user_id = %L', 'owner', :'user_a'),
  '42501', null, 'A: cannot change membership roles');
select throws_ok(format('delete from public.business_members where business_id = %L', :'biz_b'),
  '42501', null, 'A: cannot delete memberships');
select tests.logout();

select throws_ok(format('insert into public.business_members (business_id, user_id, role) values (%L, %L, %L)',
  :'biz_b', :'user_a', 'owner'), '23505', null, 'DB: a business can have only one owner');
select throws_ok(format('insert into public.business_members (business_id, user_id, role) values (%L, %L, %L)',
  :'biz_b', :'user_a', 'admin'), '23514', null, 'DB: unknown membership roles rejected');

-- ═══ Customers ══════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select lives_ok(format('insert into public.customers (business_id, name, phone_number) values (%L, %L, %L)',
  :'biz_a', 'Mama Bisi', '+2348012345678'), 'A: can add a customer to own business');
select throws_ok(format('insert into public.customers (business_id, name) values (%L, %L)', :'biz_b', 'Planted'),
  '42501', null, 'A: cannot add a customer to B''s business (business_id spoofing)');
select tests.login_as(:'user_b');
select lives_ok(format('insert into public.customers (business_id, name) values (%L, %L)', :'biz_b', 'Tunde'),
  'B: can add a customer to own business');
select tests.logout();
select id as cust_b from public.customers where business_id = :'biz_b' \gset

select tests.login_as(:'user_a');
select results_eq('select name from public.customers', $$values ('Mama Bisi'::text)$$,
  'A: sees only own customers');
select is_empty(format('select 1 from public.customers where id = %L', :'cust_b'),
  'A: cannot read B''s customer by id');
select is(tests.rows_affected(format('update public.customers set name = %L where id = %L', 'X', :'cust_b')), 0,
  'A: cannot modify B''s customer');
select is(tests.rows_affected(format('delete from public.customers where id = %L', :'cust_b')), 0,
  'A: cannot delete B''s customer');
select throws_ok(format('update public.customers set business_id = %L where business_id = %L', :'biz_b', :'biz_a'),
  '42501', null, 'A: cannot move own customer into B''s business');
select throws_ok(format('insert into public.customers (business_id, name) values (%L, %L)', :'biz_a', '   '),
  '23514', null, 'DB: blank customer names rejected');
select tests.login_as(:'user_b');
select results_eq('select name from public.customers', $$values ('Tunde'::text)$$,
  'B: sees only own customers');
select tests.logout();
select is((select name from public.customers where id = :'cust_b'), 'Tunde',
  'B''s customer unchanged after A''s attempts');

-- ═══ Products ═══════════════════════════════════════════════════════════
select tests.login_as(:'user_a');
select lives_ok(format('insert into public.products (business_id, name, unit, selling_price_kobo) values (%L, %L, %L, %s)',
  :'biz_a', 'Rice (50kg)', 'bag', 7500000), 'A: can add a product to own business');
select throws_ok(format('insert into public.products (business_id, name) values (%L, %L)', :'biz_b', 'Planted'),
  '42501', null, 'A: cannot add a product to B''s business');
select throws_ok(format('insert into public.products (business_id, name, selling_price_kobo) values (%L, %L, %s)',
  :'biz_a', 'Beans', -100), '23514', null, 'DB: negative prices rejected');
select throws_ok(format('insert into public.products (business_id, name) values (%L, %L)', :'biz_a', 'rice (50KG)'),
  '23505', null, 'DB: duplicate product names within a business rejected');
select tests.login_as(:'user_b');
select lives_ok(format('insert into public.products (business_id, name) values (%L, %L)', :'biz_b', 'Ankara'),
  'B: can add a product to own business');
select tests.logout();
select id as prod_b from public.products where business_id = :'biz_b' \gset

select tests.login_as(:'user_a');
select results_eq('select name from public.products', $$values ('Rice (50kg)'::text)$$,
  'A: sees only own products');
select is_empty(format('select 1 from public.products where id = %L', :'prod_b'),
  'A: cannot read B''s product by id');
select is(tests.rows_affected(format('update public.products set selling_price_kobo = 1 where id = %L', :'prod_b')), 0,
  'A: cannot modify B''s product');
select is(tests.rows_affected(format('delete from public.products where id = %L', :'prod_b')), 0,
  'A: cannot delete B''s product');

-- ═══ Conversations & messages ═══════════════════════════════════════════
select lives_ok(format('insert into public.assistant_conversations (business_id, user_id, title) values (%L, %L, %L)',
  :'biz_a', :'user_a', 'A chat'), 'A: can start a conversation in own business');
select throws_ok(format('insert into public.assistant_conversations (business_id, user_id) values (%L, %L)',
  :'biz_b', :'user_a'), '42501', null, 'A: cannot start a conversation in B''s business');
select throws_ok(format('insert into public.assistant_conversations (business_id, user_id) values (%L, %L)',
  :'biz_a', :'user_b'), '42501', null, 'A: cannot create a conversation on behalf of B');
select tests.login_as(:'user_b');
select lives_ok(format('insert into public.assistant_conversations (business_id, user_id, title) values (%L, %L, %L)',
  :'biz_b', :'user_b', 'B chat'), 'B: can start a conversation');
select tests.logout();
select id as conv_a from public.assistant_conversations where user_id = :'user_a' \gset
select id as conv_b from public.assistant_conversations where user_id = :'user_b' \gset

select tests.login_as(:'user_b');
select lives_ok(format('insert into public.assistant_messages (conversation_id, role, content) values (%L, %L, %L)',
  :'conv_b', 'user', 'B secret message'), 'B: can post a user message in own conversation');

select tests.login_as(:'user_a');
select lives_ok(format('insert into public.assistant_messages (conversation_id, role, content) values (%L, %L, %L)',
  :'conv_a', 'user', 'Mama Bisi buy rice'), 'A: can post a user message in own conversation');
select throws_ok(format('insert into public.assistant_messages (conversation_id, role, content) values (%L, %L, %L)',
  :'conv_a', 'assistant', 'Fake Muyiwa reply'), '42501', null, 'A: cannot forge assistant messages');
select throws_ok(format('insert into public.assistant_messages (conversation_id, role, content) values (%L, %L, %L)',
  :'conv_b', 'user', 'Injected'), '42501', null, 'A: cannot post into B''s conversation by id');
select results_eq('select id from public.assistant_conversations', format('values (%L::uuid)', :'conv_a'),
  'A: sees only own conversations');
select is_empty(format('select 1 from public.assistant_messages where conversation_id = %L', :'conv_b'),
  'A: cannot read B''s messages by manipulating conversation_id');
select results_eq('select content from public.assistant_messages', $$values ('Mama Bisi buy rice'::text)$$,
  'A: sees only own messages');
select is(tests.rows_affected(format('delete from public.assistant_conversations where id = %L', :'conv_b')), 0,
  'A: cannot delete B''s conversation');
select throws_ok(format('update public.assistant_messages set content = %L where conversation_id = %L', 'edited', :'conv_a'),
  '42501', null, 'messages are immutable for clients');
select tests.logout();
select is((select count(*)::int from public.assistant_messages where conversation_id = :'conv_b'), 1,
  'B''s messages are intact');

-- ═══ Unauthenticated access ═════════════════════════════════════════════
select tests.login_anon();
select throws_ok('select * from public.profiles', '42501', null, 'anon: cannot read profiles');
select throws_ok('select * from public.businesses', '42501', null, 'anon: cannot read businesses');
select throws_ok('select * from public.customers', '42501', null, 'anon: cannot read customers');
select throws_ok('select * from public.products', '42501', null, 'anon: cannot read products');
select throws_ok('select * from public.assistant_messages', '42501', null, 'anon: cannot read messages');
select throws_ok($$select public.create_business('x', 'y', null)$$, '42501', null,
  'anon: cannot call create_business');
select tests.logout();

-- Authenticated role but no user id in the token (e.g. malformed/expired session).
select set_config('role', 'authenticated', true);
select throws_ok($$select public.create_business('x', 'y', null)$$, '28000', null,
  'no user in token: create_business refuses');
select is((select count(*)::int from public.businesses), 0, 'no user in token: no businesses visible');
select tests.logout();

-- ═══ Static security checks ═════════════════════════════════════════════
select is(
  (select count(*)::int from pg_tables
   where schemaname = 'public' and tablename in ('profiles','businesses','business_members','customers',
     'products','assistant_conversations','assistant_messages') and rowsecurity),
  7, 'RLS is enabled on all 7 application tables');
select is_empty($$
  select policyname from pg_policies
  where schemaname = 'public' and (qual = 'true' or with_check = 'true')
$$, 'no policy uses USING (true) / WITH CHECK (true)');
select is_empty($$
  select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','private') and p.prosecdef
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
$$, 'every SECURITY DEFINER function pins its search_path');
select ok(not has_function_privilege('anon', 'public.create_business(text,text,text)', 'execute'),
  'anon has no EXECUTE on create_business');

select * from finish();
rollback;
