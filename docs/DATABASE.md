# MTA database

PostgreSQL on Supabase. Every table in `public` has Row Level Security enabled. Migrations live in `supabase/migrations/` and are applied in filename order.

| # | File | Contents |
| --- | --- | --- |
| 1 | `20261216000100_core_schema.sql` | `private` schema, all tables, constraints, indexes, `updated_at` triggers |
| 2 | `20261216000200_security.sql` | Authorization helpers, column-level grants, RLS policies |
| 3 | `20261216000300_provisioning.sql` | Sign-up profile trigger, profile backfill, `create_business()` RPC |
| 4 | `20261216000400_ledger_schema.sql` | Ledger tables, composite same-business FKs, reference counters, append-only guards, RLS |
| 5 | `20261216000500_ledger_functions.sql` | Financial RPCs (record, reverse, balances, summary, history) and execute grants |
| 6 | `20261216000600_assistant_operations.sql` | Shared validators (`validate_*_input`), `record_*` rebuilt on them (same behaviour), `assistant_pending_operations`, `assistant_prepare/confirm/cancel_operation` |
| 7 | `20261216000700_assistant_turns.sql` | Idempotent assistant turns (claim / complete), Realtime progress events |
| 8 | `20261216000800_service_role_grants.sql` | Service-role grants for the Edge Function |
| 9 | `20261216000900_assistant_task_progress.sql` | Progress events on turns, private Realtime topic `muyiwa:<user_id>` |
| 10 | `20261217001000_user_preferences.sql` | Per-user preferences (language, assistant name, voice replies, onboarding) |
| 11 | `20261217002000_live_sleep_settings.sql` | Live Mode sleep and wake settings |
| 12 | `20261217003000_analytics.sql` | Read-only analytics functions (overview, time series, products, customers, inventory), saved report definitions and snapshots (`analytics_reports`), save/update/refresh/delete RPCs with idempotency |
| 13 | `20261217004000_agent_tasks.sql` | `agent_tasks` (durable, checkpointed analysis tasks), start/checkpoint/finish/control/claim RPCs, Realtime `task` broadcasts on `muyiwa:<user_id>` |
| 14 | `20261218001000_analytics_transactions_null_kind.sql` | `analytics_transactions` treats a NULL kind as `all` (previously returned no rows silently) |

Migrations 4–5 are **additive**: they create new objects and add one unique constraint, `customers (business_id, id)`. They do not modify or delete existing data.

## Relationships

```
auth.users ─1:1─ profiles
auth.users ─1:N─ businesses (owner_id)
auth.users ─N:M─ businesses via business_members (role)   ← authorization source of truth
businesses ─1:N─ customers
businesses ─1:N─ products
businesses ─1:N─ assistant_conversations ─1:N─ assistant_messages
auth.users ─1:N─ assistant_conversations (user_id)
businesses ─1:N─ transactions (sales) ─1:N─ transaction_items ─N:1─ products (optional)
customers  ─1:N─ transactions          (optional: walk-in cash sales have no customer)
transactions ─1:N─ repayments ─N:1─ customers   (repayment.customer = sale.customer, enforced by FK)
businesses ─1:N─ expenses, agent_activity
```

## Tables

| Table | Purpose | Important columns | FKs / ON DELETE |
| --- | --- | --- | --- |
| `profiles` | Extends an Auth user | `full_name`, `phone_number`, `preferred_language` (`en` / `pcm` / `yo`) | `id → auth.users` CASCADE |
| `businesses` | A trader's shop | `business_name`, `business_type`, `currency` (`NGN` only) | `owner_id → auth.users` RESTRICT |
| `business_members` | Who may act for which business | `role` (`owner` for now); unique `(business_id, user_id)`; one owner per business | `business_id` CASCADE, `user_id` CASCADE |
| `customers` | A business's customers | `name`, `phone_number`, `notes`. **No stored balance**: balances will be derived from the ledger. | `business_id` RESTRICT |
| `products` | Basic catalogue | `unit`, `selling_price_kobo`, `purchase_cost_kobo` (bigint kobo), `quantity_in_stock`, `low_stock_threshold`; name unique per business, case-insensitive | `business_id` RESTRICT |
| `assistant_conversations` | Muyiwa chat threads | `title` | `business_id` RESTRICT, `user_id` CASCADE |
| `assistant_messages` | Chat log (immutable) | `role` (`user` / `assistant` / `system`), `content` (1–8000 chars), `structured_data` (JSON object) | `conversation_id` CASCADE |

Money is stored as integer **kobo** (`bigint`, ≥ 0). Names are trimmed and length-checked. Phone numbers are validated with a CHECK constraint.

**ON DELETE policy.** Business-owned data uses RESTRICT, so deleting a business can never silently erase records. Future ledger tables will also use RESTRICT. An Auth user who owns a business cannot be deleted until that is resolved deliberately.

## Authorization model

- Access to business data depends on a `business_members` row linking the user to the business. `owner_id` records who created the business; it does not grant access by itself.
- `private.is_business_member(business_id)` and `private.has_business_role(business_id, role)` are `SECURITY DEFINER` with `search_path = ''`. This lets policies check membership without recursing into `business_members`' own RLS. The `private` schema is not exposed through the Data API.
- Clients have **no** insert, update or delete privilege on `business_members` or `businesses` (apart from renaming). The only way to create a business is `public.create_business()`, which takes the owner from the JWT (`auth.uid()`), never from the request.
- Column-level grants stop clients from changing `id`, `owner_id`, `business_id`, `user_id` or timestamps, even on rows they can edit.
- `anon` has no privileges on any table or on `create_business`.

## RLS policies (all scoped to the `authenticated` role)

| Table | SELECT | INSERT | UPDATE | DELETE |
| --- | --- | --- | --- | --- |
| profiles | own row | — (created by trigger) | own row: name, phone, language | — |
| businesses | member | — (RPC only) | owner: name, type | — |
| business_members | member of that business | — | — | — |
| customers | member | member | member: name, phone, notes | member |
| products | member | member | member: product fields | member |
| assistant_conversations | own and member | own and member | own: title | own |
| assistant_messages | in own conversation | own conversation, `role = 'user'` only | — | — (cascades with conversation) |

No policy uses `USING (true)`; a test checks this.

## Provisioning

1. **Sign-up.** Supabase Auth inserts into `auth.users`, and the `on_auth_user_created` trigger creates the `profiles` row using `full_name` from the sign-up metadata. This happens whether or not email confirmation is enabled.
2. **Onboarding.** The client calls `rpc('create_business', { p_full_name, p_business_name, p_business_type })`. In one transaction, it:
   - takes a per-user advisory lock,
   - upserts the profile name,
   - returns the existing business if the user already owns one,
   - otherwise inserts the business and the `owner` membership.

   Repeated or concurrent calls cannot create duplicates. In local testing, 6 parallel calls produced 1 business.

## Ledger (Phase 3)

| Table | Purpose | Key columns and rules |
| --- | --- | --- |
| `transactions` | Sales (cash, credit, part-paid) | `reference_number` (S-000001, unique per business), `total_amount_kobo` > 0, `amount_paid_kobo` between 0 and total, `transaction_date` (Lagos date), `status` confirmed/reversed, `idempotency_key` (unique per business). A sale with an unpaid balance **must** have a customer. |
| `transaction_items` | Lines of a sale | `line_number`, `description`, `quantity` > 0 (up to 3 decimals), `unit_price_kobo` ≥ 0, `line_total_kobo` = round(quantity × unit price) enforced by CHECK, optional `product_id` |
| `repayments` | Money received against **one** sale | `amount_kobo` > 0, `payment_method`, `payment_date` (Lagos date, not before the sale), `reference_number` (R-000001), status, idempotency key |
| `expenses` | Business spending | `category` (stock_purchase, transport, rent, electricity, staff, packaging, other), `description` (required for "other"), `amount_kobo` > 0, `expense_date`, `payment_method`, reference E-000001 |
| `agent_activity` | Audit trail | `action`, `action_reference`, `status`, `metadata` (JSON object). Every financial write and reversal is logged here; Muyiwa will log here too. |

**No stored balances.** A sale's outstanding amount is total − paid at sale − confirmed repayments. A customer's debt is the sum of that across their confirmed sales. Both are computed by `private.sale_outstanding()` on every read.

**Same-business guarantees (foreign keys, not just code):**
- `transactions (business_id, customer_id)` → `customers (business_id, id)`
- `repayments (business_id, customer_id)` → `customers (business_id, id)`
- `repayments (business_id, transaction_id, customer_id)` → `transactions (business_id, id, customer_id)`. A repayment can never point at another business's sale or at a sale belonging to another customer.

**Append-only history.** Triggers block every UPDATE and DELETE on ledger tables for every role, including `service_role`. The single exception is the reversal transition (confirmed → reversed), and even then only `status`, `reversed_at`, `reversed_by` and `reversal_reason` may change. Amounts can never be edited. All foreign keys use RESTRICT.

**Reporting dates.** Each record stores a business date (`transaction_date`, `payment_date`, `expense_date`) computed in **Africa/Lagos**. A sale at 23:30 Lagos time (22:30 UTC) is therefore reported on the correct day. Weeks run Monday–Sunday. `created_at` uses `clock_timestamp()`, so rows written in one transaction keep a strict order.

## Ledger functions

Clients cannot insert, update or delete ledger rows (no privileges and no policies). All writes go through these functions:

| Function | Kind | What it does |
| --- | --- | --- |
| `record_sale(business, key, items, amount_paid, customer?, new_customer_name?, new_customer_phone?, description?, date?)` | write | Validates items and computes every line total and the sale total in SQL. Optionally creates the customer. Writes the sale, items and audit entry in one transaction. |
| `record_repayment(business, key, sale, amount, method?, date?, customer?)` | write | Locks the sale row (`FOR UPDATE`), re-computes its balance, rejects overpayment, then writes. The customer comes from the sale; `customer?` must match it if given. |
| `record_expense(business, key, category, amount, description?, method?, date?)` | write | Validates and writes one expense. |
| `reverse_sale` / `reverse_repayment` / `reverse_expense` (business, id, reason) | write (owner) | Marks the record reversed with who, when and why. A sale with confirmed repayments cannot be reversed until those repayments are reversed. Repeating a reversal is harmless. |
| `get_customer_balance(business, customer)` | read | Total bought, credit given, repaid, outstanding, open sales |
| `get_customer_balances(business)` | read | Every customer with their outstanding balance, largest first |
| `get_business_financial_summary(business, as_of?)` | read | Today and this week (revenue, paid at sale, credit given, repayments, cash received, expenses), a 7-day breakdown, outstanding debt, all-time repayments, and profit (always `available: false` for now) |
| `get_transaction_history(business, kind?, customer?, only_outstanding?, limit?, offset?)` | read | Unified newest-first list. Sales show their current balance; repayments show the sale's balance just after that repayment. |

- Write functions are `SECURITY DEFINER` with `search_path = ''`. Each verifies `auth.uid()` and business membership itself, and filters every query by `business_id`.
- Read functions are `SECURITY INVOKER`, so RLS still applies on top of their checks.
- Only `authenticated` may execute them; `anon` and `PUBLIC` cannot. No function runs arbitrary SQL.

**Idempotency.** Every write takes an `idempotency_key` (a UUID per user action). A per-key advisory lock plus a unique `(business_id, idempotency_key)` constraint means a retry, a double-tap or a concurrent duplicate returns the original record with `replayed: true`. Reusing a key with different amounts is rejected (`idempotency_conflict`).

**Error contract.** Errors use SQLSTATE `28000` (not signed in), `42501` (no access), `22023` (invalid request) or `55000` (record can't change). A machine-readable reason is in `hint`, e.g. `overpayment`, `customer_required`, `sale_not_found`, `no_balance`, `has_repayments`, `idempotency_conflict`. Messages are written to be shown to traders.

## Muyiwa pending operations (migration 6)

| Table | Purpose | Rules |
| --- | --- | --- |
| `assistant_pending_operations` | A proposed sale, repayment, expense or customer awaiting the trader's confirmation | Holds `kind`, server-normalised `params`, the DB-computed `preview`, `expires_at` (15 minutes), its own `idempotency_key`, `status` (pending / confirmed / cancelled / expired) and `result`. Owners get SELECT only. A trigger makes the content immutable, and status can leave `pending` only once. |

- `assistant_prepare_operation(business, conversation, kind, params, language)` validates with the same functions as `record_*` and writes **nothing** to the ledger.
- `assistant_confirm_operation(id)` is single-use and expiry-checked. It executes `record_*` with the stored parameters and key.
- `assistant_cancel_operation(id)` cancels a pending card.

See [MUYIWA.md](MUYIWA.md).

## Muyiwa turns (migration 7)

| Table | Purpose | Rules |
| --- | --- | --- |
| `assistant_turns` | One row per typed or spoken turn the browser submitted, keyed by `(user_id, client_turn_id)`, so a repeated submission replays the first result instead of calling the model again | Stores only `kind`, `status` (processing / completed / failed), `attempts` (≤ 10), the conversation and a small `response` (conversation id, created message ids, navigation key). **No audio, transcript, names or amounts.** Owners get SELECT only; writes go through the two functions below. |

- `assistant_claim_turn(client_turn_id, conversation_id, kind)` returns `new`, `retry` (earlier attempt failed or stalled > 90 s), `processing` (in flight) or `completed` (with the stored response), plus the user's turn count in the last minute. The conversation must belong to the caller; the business is taken from it.
- `assistant_complete_turn(client_turn_id, status, response)` closes the caller's in-flight turn.

## Muyiwa task progress (migration 9)

A Muyiwa task **is** a turn, so progress lives on `assistant_turns` rather than in new tables:

| Column | Meaning |
| --- | --- |
| `stage` | Current lifecycle stage: `received`, `interpreting`, `understood`, `retrieving_data`, `resolving_entities`, `preparing_action`, `awaiting_confirmation`, `executing_action`, `completed`, `failed`, `cancelled` |
| `seq` | +1 for every event; gapless and never reused (a retry continues the numbering) |
| `events` | Ordered log `[{seq, stage, detail, lang, at}]`, at most 24. `detail` is a code (`^[a-z_]{1,32}$`), never a name, amount or sentence |

- `assistant_turn_progress(client_turn_id, stage, detail, lang)` appends a non-final event to the caller's in-flight turn. An event identical to the last one is not written (no write, no broadcast).
- `assistant_complete_turn(…, p_stage, p_detail)` now records the final stage. A `failed` turn can only end in `failed`; the old 3-argument call still works.
- `assistant_claim_turn` also accepts kind `decision` (Confirm/Cancel taps) and allows **one task in progress per user** (hint `turn_busy`; a turn idle for 90 s no longer blocks). Replays of a finished turn are always allowed.
- **Realtime.** A trigger sends every change of `stage`, `seq` or `status` with `realtime.send(…, 'turn', 'muyiwa:<user_id>', private => true)`. The payload is ids, codes and the event log; it has no response, business or user ids. A policy on `realtime.messages` lets only that user receive on that topic, and there is no insert policy, so clients cannot send on it. A broadcast failure is swallowed and never fails the turn.

## Testing

| Suite | What it covers | Result in development |
| --- | --- | --- |
| `supabase/tests/database/01_rls_isolation.test.sql` | Profiles, businesses, memberships, customers, products, conversations, anon access | 79/79 pass |
| `supabase/tests/database/02_ledger.test.sql` | Cash, credit and part-paid sales; validation; rounding; idempotency; atomic rollback; partial and full repayments; overpayment; wrong-customer repayments; expenses; hand-calculated summary figures; Lagos midnight dates; customer balances and history; reversals; immutability; cross-business attacks; anon access | 131/131 pass |
| `supabase/tests/database/03_assistant_operations.test.sql` | Prepare, confirm, cancel, single use, expiry, tampering, re-validation at confirm, cross-user and anon access | 52/52 pass |
| `supabase/tests/database/04_assistant_turns.test.sql` | Claim/complete/replay/retry, one task at a time, stalled turns, attempt cap, validation, per-user isolation, no direct writes, anon access, no transcript/audio columns | 30/30 pass |
| `supabase/tests/database/05_service_role_grants.test.sql` | Exactly the privileges the function's service client needs (migration 8) | 8/8 pass |
| `supabase/tests/database/06_task_progress.test.sql` | Ordered events, dedupe, validation (codes only), final stages, failed-stays-failed, retries, decision tasks, the event cap, broadcast topic/privacy/payload, who can receive, broadcast failure tolerance | 47/47 pass |
| `src/lib/money.test.ts` | Naira parsing, quantity parsing, rounding parity with the database, formatting | 8/8 pass |
| Concurrency (manual scripts) | 6 simultaneous ₦7,000 repayments on ₦20,000 owed → 2 accepted, 4 rejected, ₦6,000 left; 6 simultaneous same-key sales → 1 sale | pass |

- **Run locally:** `PGHOST=… PGUSER=postgres npm run test:db` (needs PostgreSQL 15+ with pgTAP) and `npm run test:unit` (needs Node 22.6+).
- **With the Supabase CLI (Docker):** `npx supabase start && npx supabase db reset && npx supabase test db`
- `scripts/db/supabase-shim.sql` is for local testing only. Never run it on Supabase.

## Migration 15 — task fencing and durable control (local only)

`20261218002000_agent_task_fencing.sql`: `agent_tasks.worker_id/worker_epoch/instruction_version/instruction_log`; `agent_task_start/claim` issue a fence token; `agent_task_checkpoint/finish` require it (`stale_worker`, `superseded`, `final`, `cancel_requested` reasons); cancel is never downgraded or cleared; `agent_task_revise` (compare-and-set); trigger `agent_tasks_guard`. Rollback: `supabase/rollbacks/20261218002000_agent_task_fencing.down.sql`, proved by `npm run test:db:rollback`. Not applied to any remote database. Deploy order: database first for the new function build; old function build first for a rollback.

## Migration 16 — providers, inventory, task redirect (local only)

`20261218003000_providers_inventory.sql`:
- Provider tables (private) and service-role functions (`provider_health_*`, `provider_budget_*`, `provider_usage_record`, `provider_budget_status`). `provider_status()` is for the app.
- `stock_movements`, written only by triggers (manual edits, `record_stock_movement`, sale decrement, reversal restore).
- `stock` operation kind (prepare/confirm re-created from migration 6 with that branch only).
- `get_stock_overview`.
- `agent_task_redirect`.

Rollback: `supabase/rollbacks/20261218003000_providers_inventory.down.sql`. Not applied to any remote database.
