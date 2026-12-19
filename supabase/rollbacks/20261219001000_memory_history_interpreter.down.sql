-- Rollback of migration 17. IRREVERSIBLE for: stored memories, interpreter-mode flags and the new
-- preference values (they are dropped). Conversations and messages themselves are kept; any
-- interpreter conversation simply becomes an ordinary one with its translation turns as messages.
drop function if exists public.list_conversations(uuid, integer);
drop table if exists public.assistant_memories;
alter table public.user_preferences
  drop column if exists auto_save,
  drop column if exists interaction_mode,
  drop column if exists interpreter_direction,
  drop column if exists business_context;
drop index if exists public.assistant_conversations_mode_idx;
alter table public.assistant_conversations drop column if exists mode;

-- agent_tasks.kind back to the Prototype 1.4 list. Tasks of the removed kind are analysis runs only
-- (read-only; no ledger record depends on them), so they are deleted first or the constraint could not be re-added.
delete from public.agent_tasks where kind = 'day_review';
alter table public.agent_tasks drop constraint if exists agent_tasks_kind_check;
alter table public.agent_tasks add constraint agent_tasks_kind_check check (kind in (
  'period_summary', 'period_compare', 'top_debtors', 'restock_list', 'expense_change',
  'inactive_customers', 'forecast', 'business_impact', 'restock_advice'));
