-- Migration 8: service_role has exactly the privileges the Muyiwa function uses.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select ok(has_table_privilege('service_role', 'public.assistant_messages', 'INSERT'), 'service_role can insert assistant messages');
select ok(has_table_privilege('service_role', 'public.assistant_messages', 'SELECT'), 'service_role can read back the inserted message');
select ok(not has_table_privilege('service_role', 'public.assistant_messages', 'UPDATE'), 'service_role cannot rewrite messages');
select ok(not has_table_privilege('service_role', 'public.assistant_messages', 'DELETE'), 'service_role cannot delete messages');
select ok(has_table_privilege('service_role', 'public.assistant_conversations', 'SELECT'), 'service_role can read conversations');
select ok(has_column_privilege('service_role', 'public.assistant_conversations', 'updated_at', 'UPDATE'), 'service_role can bump updated_at');
select ok(not has_column_privilege('service_role', 'public.assistant_conversations', 'business_id', 'UPDATE'), 'service_role cannot change a conversation''s business');
select ok(not has_table_privilege('service_role', 'public.assistant_conversations', 'INSERT'), 'service_role cannot create conversations');

select * from finish();
rollback;
