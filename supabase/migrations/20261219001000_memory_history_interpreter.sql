-- Migration 17 (Prototype 1.5): persistent context, memory and the Buyer–Seller Interpreter.
--
-- 1. assistant_conversations.mode  — 'assistant' (normal chat) or 'interpreter' (translation turns).
--    Interpreter turns are stored like any conversation so they can be replayed and spoken,
--    but they NEVER create financial records.
-- 2. user_preferences: auto_save, interaction_mode, interpreter_direction, business_context.
--    Preferences only change how Muyiwa behaves for the user; they never grant access.
-- 3. assistant_memories            — short, user-stated notes ("Juwon pays on Fridays"). Kept apart
--    from the ledger: no amount or balance is ever read from here.
-- 4. public.list_conversations()   — the History list (title, date, counts of records saved in each
--    conversation, customers touched). Counts come from the stored result cards, which the server
--    writes only after the database confirmed a write; the ledger itself stays the source of truth.
--
-- Local file only: apply with `npm run db:push` after reviewing. Rollback:
-- supabase/rollbacks/20261219001000_memory_history_interpreter.down.sql

-- 1 ── conversation mode ────────────────────────────────────────────────
alter table public.assistant_conversations
  add column mode text not null default 'assistant' check (mode in ('assistant', 'interpreter'));
grant insert (mode) on public.assistant_conversations to authenticated;
create index assistant_conversations_mode_idx on public.assistant_conversations (user_id, business_id, mode, updated_at desc);

-- 2 ── preferences ─────────────────────────────────────────────────────
alter table public.user_preferences
  add column auto_save boolean not null default true,
  add column interaction_mode text not null default 'voice' check (interaction_mode in ('voice', 'text')),
  add column interpreter_direction text not null default 'auto' check (interpreter_direction in ('auto', 'en_yo', 'yo_en')),
  add column business_context text check (business_context is null or char_length(business_context) <= 400);
grant update (auto_save, interaction_mode, interpreter_direction, business_context) on public.user_preferences to authenticated;

-- 3 ── memories ────────────────────────────────────────────────────────
create table public.assistant_memories (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  kind            text not null default 'note' check (kind in ('note', 'customer_note', 'preference')),
  subject         text check (subject is null or char_length(subject) between 1 and 80),
  body            text not null check (char_length(btrim(body)) between 1 and 400),
  conversation_id uuid references public.assistant_conversations (id) on delete set null,
  created_at      timestamptz not null default now()
);
create index assistant_memories_owner_idx on public.assistant_memories (user_id, business_id, created_at desc);
create index assistant_memories_subject_idx on public.assistant_memories (user_id, business_id, lower(subject));

alter table public.assistant_memories enable row level security;
create policy "memories: own read" on public.assistant_memories
  for select to authenticated using (user_id = (select auth.uid()) and private.is_business_member(business_id));
create policy "memories: own insert" on public.assistant_memories
  for insert to authenticated with check (user_id = (select auth.uid()) and private.is_business_member(business_id));
create policy "memories: own delete" on public.assistant_memories
  for delete to authenticated using (user_id = (select auth.uid()) and private.is_business_member(business_id));
revoke all on public.assistant_memories from anon, authenticated;
grant select, delete on public.assistant_memories to authenticated;
grant insert (business_id, user_id, kind, subject, body, conversation_id) on public.assistant_memories to authenticated;

-- 4 ── history list ────────────────────────────────────────────────────
-- SECURITY INVOKER: the caller's own RLS decides which conversations and messages are visible.
create function public.list_conversations(p_business_id uuid, p_limit integer default 30)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with c as (
    select * from public.assistant_conversations
    where business_id = p_business_id and user_id = (select auth.uid())
    order by updated_at desc
    limit least(greatest(coalesce(p_limit, 30), 1), 100)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', c.title, 'mode', c.mode,
      'created_at', c.created_at, 'updated_at', c.updated_at,
      'message_count', s.n, 'saved_count', s.saved, 'customers', s.customers, 'last_text', s.last_text
    ) order by c.updated_at desc), '[]'::jsonb)
  from c
  cross join lateral (
    select
      (select count(*) from public.assistant_messages m where m.conversation_id = c.id) as n,
      (select count(*) from public.assistant_messages m
        where m.conversation_id = c.id and m.structured_data -> 'card' ->> 'type' = 'result') as saved,
      coalesce((select jsonb_agg(distinct q.x) from (
        select m.structured_data -> 'card' -> 'result' ->> 'customer_name' as x
        from public.assistant_messages m
        where m.conversation_id = c.id and m.structured_data -> 'card' ->> 'type' = 'result'
      ) q where q.x is not null), '[]'::jsonb) as customers,
      (select left(m.content, 140) from public.assistant_messages m
        where m.conversation_id = c.id and m.role = 'assistant' order by m.created_at desc limit 1) as last_text
  ) s;
$$;
revoke all on function public.list_conversations(uuid, integer) from public, anon;
grant execute on function public.list_conversations(uuid, integer) to authenticated;

-- ── agent_tasks.kind: the chained "day_review" analysis (Prototype 1.5) ────
-- Adds one value to the allowed kinds. Nothing else about agent tasks changes.
alter table public.agent_tasks drop constraint if exists agent_tasks_kind_check;
alter table public.agent_tasks add constraint agent_tasks_kind_check check (kind in (
  'period_summary', 'period_compare', 'top_debtors', 'restock_list', 'expense_change',
  'inactive_customers', 'forecast', 'business_impact', 'restock_advice', 'day_review'));
