-- Migration 8: explicit least-privilege grants for the Edge Function's service client.
--
-- Migration 2 revoked table privileges from anon/authenticated and relied on
-- Supabase's default grants for service_role. Not every project has those
-- defaults, which surfaced as 42501 "permission denied for table
-- assistant_messages" when Muyiwa saved a reply. Grant only what the function
-- actually does (see supabase/functions/muyiwa/store.ts):
--   * insert + read back Muyiwa's reply
--   * bump the conversation's updated_at
-- service_role bypasses RLS; these grants are the only limit on it.

-- Same result whether or not the project had default grants for service_role.
revoke all on public.assistant_messages, public.assistant_conversations from service_role;

grant select, insert on public.assistant_messages to service_role;
grant select on public.assistant_conversations to service_role;
grant update (updated_at) on public.assistant_conversations to service_role;
