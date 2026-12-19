-- Migration 10: per-user preferences (interface language, assistant name, reply
-- language, voice replies, adaptive endpointing profile, onboarding state).
--
-- Preferences are personal, not business data: one row per auth user, visible
-- and writable only by that user. They NEVER grant access to anything — RLS on
-- business tables is unchanged. Values are validated here, not just in the app.

create table public.user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- Language of the app's interface (menus, buttons). Independent of the others.
  ui_language text not null default 'en' check (ui_language in ('en', 'pcm', 'yo', 'ig', 'ha')),
  -- What the assistant is called. Display only: engines, tools and permissions do not depend on it.
  assistant_name text not null default 'Muyiwa'
    check (char_length(btrim(assistant_name)) between 1 and 24 and assistant_name ~ '^[[:alpha:]][[:alpha:] .''-]*$'),
  -- The assistant's reply language for NEW conversations ('auto' = from the first clear message).
  reply_language text not null default 'auto' check (reply_language in ('auto', 'en', 'pcm', 'yo')),
  -- Spoken replies: auto (after voice turns), on, off.
  voice_replies text not null default 'auto' check (voice_replies in ('auto', 'on', 'off')),
  -- Adaptive endpointing state (bounded numbers only; validated again by the app). Small by construction.
  vad_profile jsonb not null default '{}'::jsonb
    check (jsonb_typeof(vad_profile) = 'object' and pg_column_size(vad_profile) <= 2048),
  onboarding_completed boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.user_preferences enable row level security;

create policy "own preferences: read" on public.user_preferences
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own preferences: create" on public.user_preferences
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own preferences: update" on public.user_preferences
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own preferences: delete" on public.user_preferences
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.user_preferences from anon, authenticated;
grant select, insert, delete on public.user_preferences to authenticated;
grant update (ui_language, assistant_name, reply_language, voice_replies, vad_profile, onboarding_completed, updated_at)
  on public.user_preferences to authenticated;

create function private.touch_user_preferences() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger user_preferences_touch before update on public.user_preferences
  for each row execute function private.touch_user_preferences();
