# MTA Prototype 1.3 + 1.4 — handoff

Date: 2026-12-18. Built on Phase 2 (migration 15). Everything below was implemented in the build workspace. It has been typechecked, linted, unit-tested and bundled, but **never run against real Supabase, real Gemini, Groq, OpenRouter or a real phone**. Migrations 15 and 16 are local files only.

## 1. What Prototype 1.3 now does

- **Provider router.** Capability-aware routing (`supabase/functions/_shared/muyiwa/providers/`):
  - Typed understanding and narration go Gemini → Groq → OpenRouter.
  - Voice goes to Gemini. If Gemini cannot hear the recording (timeout, 429, 5xx, open circuit), **Groq Whisper** transcribes it and the transcript is understood as text.
  - Live search stays on Gemini only.
  - Each provider has a circuit breaker (shared through Postgres) and bounded retry with jitter for transient errors only.
  - The whole chain shares one deadline. 429 is handled with Retry-After.
  - Spend is tracked per call. Paid OpenRouter calls reserve their cost before the call under a strict, expiring ceiling of at most $8.
  - Every reply that a backup produced is labelled as such.
- **Fast path.** Common requests are understood by rules with no AI call (`fast-path.ts`):
  - Summaries, debts, balances, history, navigation, stock checks and updates, reminders.
  - Simple sales ("sold 3 bags of rice to Juwon for 45k on credit"), repayments ("Juwon paid 5k") and expenses ("spent 2k on transport").
  - The output is the same structure the model produces, so customer resolution, database-priced previews and explicit confirmation still apply.
  - English and common Pidgin only; Yoruba and anything unusual goes to the model.
- **Context.** Muyiwa tracks the customer in focus and the last action (`conversation.ts`), taken from stored cards only. So "How much does he still owe?" and "Remind him" resolve, and the model gets a one-line focus instead of a longer history (5 turns, down from 8).
- **Corrections without starting over:**
  - "Change the quantity to five", "make it 4 bags", "change the price to 30k" and "change customer to Bisi" rebuild the unsaved card. The old card is cancelled by the database and the new one still needs a yes.
  - "Don't save that yet" cancels the card.
  - "Add another one" re-proposes the last saved sale.
- **Interruptible conversation:**
  - **Stop** (button, or typing "stop/wait/cancel") silences speech at once.
  - It aborts the in-flight request. The server's model call is cancelled through `req.signal` and nothing new is saved; at most an "Okay, I stopped" note is stored.
  - It cancels a running analysis through the Phase 2 fenced control, and work already saved stays saved.
  - Tapping the mic while a request is being understood also interrupts it.
- **Redirecting a running analysis.** "Actually, compare it with last week" pauses the task at its next step, then redirects it (`agent_task_redirect`, migration 16):
  - Compare-and-set on the instruction version.
  - The old worker is fenced out.
  - Finished steps are kept when the period is unchanged.
  - The same task runs the new instruction.
- **Instruction queue.** Messages sent while Muyiwa is busy are queued, up to 5:
  - Corrections jump ahead and run next.
  - Queued items can be removed.
  - A 409 ("still finishing") is retried automatically, up to 5 times.
- **States.** The single derived state now also covers `transcribing`, `cancelling`, `modifying`, `paused` and `queued`, on top of listening, understanding, planning, executing, speaking, interrupted, completed and failed.
- **Talk over Muyiwa** (Live mode, opt-in, off by default). The mic stays open while Muyiwa speaks, and Muyiwa stops the moment your speech is detected. This is best with headphones.

## 2. What Prototype 1.4 now does

- **Inventory.** Stock changes go through the same Muyiwa prepare → **Confirm** path as money, as a new operation kind `stock`:
  - Stock in ("I received 10 bags of rice"), out ("remove 2 crates of eggs from stock") and counts ("5 cartons of Indomie left").
  - Every quantity change is logged in `stock_movements`, whoever made it.
  - A confirmed sale reduces a stocked product with the same name, never below zero and never failing the sale.
  - Reversing a sale puts its stock back.
  - "Check my stock" and "how many rice do I have" answer from the database, with low-stock flags.
- **Debt reminders.** "Remind Juwon to pay" shows an editable draft with the balance from the database. You press **Open in WhatsApp** or **Copy** and send it yourself; Muyiwa never sends messages.
- **Follow-ups.** Tappable follow-ups after replies, e.g. after a balance: "Remind Juwon to pay" and "Show Juwon's history".
- **Reply badges:**
  - "Instant · understood without AI" for fast-path replies.
  - "Answered by a backup AI service".
  - "Heard by a backup speech service — check names and amounts".
  - "Card updated with your correction".
- **Degraded-mode banner** when Gemini's circuit is open server-side.
- **Insights on Summary.** Calculated in code from three parallel read-only queries:
  - Last 7 days against the 7 before.
  - Credit share of sales.
  - Top debtor, with a reminder suggestion.
  - Low stock.
  - Each source fails independently and the panel says which part is missing.
  - Facts and suggestions are labelled differently.
- **Customers & Stock page.** Shows the recent stock changes from the movement log.

## 3. Biggest user-experience changes

1. Simple requests answer **without waiting for an AI call**.
2. **Stop** actually stops the server-side work, not just the screen.
3. You can **fix a card by saying what's wrong** instead of cancelling and retyping.
4. "He", "him" and "another one" work.
5. Stock and reminders are part of the same conversation and confirmation flow.
6. When Gemini is busy, a backup can still answer (if you configure keys), and the app says so.

## 4. Provider routing — what is genuinely integrated

| Provider | Used for | Status |
|---|---|---|
| Gemini | voice understanding, typed understanding, narration, search, TTS | Integrated (as before). Typed chat was confirmed live by you on Dec 16. |
| Groq | text/JSON fallback; Whisper STT fallback for voice | **Code integrated, never called.** Needs `GROQ_API_KEY` + `GROQ_MODEL`. Endpoints taken from Groq's API reference. |
| OpenRouter | second text/JSON fallback | **Code integrated, never called.** Needs `OPENROUTER_API_KEY` + `OPENROUTER_MODEL`. Only `:free` models unless `AI_COST_POLICY=budgeted`. |
| NaijaLLM | specialist STT re-hearing (speech routing), optional TTS | Unchanged from earlier prototypes. |
| PlotWeaver | — | **Not integrated.** It advertises Nigerian-language ASR, TTS and translation, but I found no public API contract, so nothing was guessed. It is listed in `providers/registry.ts`. |

Budget rules (`providers/budget.ts`):
- The default `free_only` never calls a paid model.
- `budgeted` reserves `OPENROUTER_MAX_COST_PER_CALL_USD` (default $0.01) before each call and settles the reported `usage.cost` after it.
- The ceiling is capped at $8 in both code and SQL, and can only go down.
- Paid calls stop at `OPENROUTER_BUDGET_EXPIRES_AT` (default 2026-12-19T16:00Z).
- If the ledger is unreachable, paid calls are denied.
- Check spend with `select public.provider_budget_status();` in the SQL editor (service role).

## 5. Voice and interruption architecture

- **Capture** is unchanged and still tap- or wake-phrase-initiated. VAD endpointing (≈0.8 s silence, adaptive) and the wake-phrase pre-roll mean there is no fixed recording window and the beginning of an utterance is kept.
- **Not streaming.** Gemini is called request/response with the finished recording. There is no streaming transcription or streaming reply text, and I did not fake one. Progress stages still arrive live over Realtime.
- **Interrupt path:**
  1. The client aborts its `fetch` (AbortController, passed through `supabase.functions.invoke`).
  2. On the server, `req.signal` reaches the router and the Gemini/Groq/OpenRouter calls are aborted.
  3. The engine stores nothing new for a voice turn, or only an "I stopped" note for a typed turn.
  4. An analysis is paused at its next step (a correction) or cancelled (Stop).
- Confirm/Cancel taps are never interrupted.

## 6. Files and migrations

**Migration 16** (`supabase/migrations/20261218003000_providers_inventory.sql`, local only) adds:
- provider health, budgets, reservations and usage (private tables plus service-role functions, and `provider_status()` for the app);
- `stock_movements` plus logging triggers (manual edits, Muyiwa stock operations, sales and sale reversals);
- `validate_stock_input` and `record_stock_movement`;
- the `stock` operation kind (prepare/confirm re-created from migration 6 with only that branch added);
- `get_stock_overview`;
- `agent_task_redirect`.

Rollback: `supabase/rollbacks/20261218003000_providers_inventory.down.sql`.
- It was checked locally (down, then up again) with a pending stock operation present.
- Irreversible: stock-movement history and provider usage/spend history. Product quantities are kept.

**New server files:**
- `providers/{contracts,breaker,retry,budget,openai-compatible,groq-stt,ledger,config,router,registry}.ts`
- `conversation.ts`, `fast-path.ts`

**Changed server files:**
- `engine.ts`, `planner.ts`, `prompt.ts`, `schema.ts`, `types.ts`, `i18n.ts`, `gemini.ts`
- `agent/run.ts`, `agent/text.ts`
- `muyiwa/index.ts`, `muyiwa/store.ts`

**Client:**
- New: `src/lib/muyiwa/controller.ts`, `src/components/summary/insights-panel.tsx`
- Changed: `src/lib/muyiwa/agent.ts`, `src/components/muyiwa/muyiwa-provider.tsx`, `src/components/assistant/{assistant-chat,muyiwa-cards}.tsx`, `src/components/muyiwa/live-agent.tsx`, `src/components/customers/customers-stock-view.tsx`, `src/app/(app)/summary/page.tsx`, `src/lib/prefs/local.ts`, `src/types/database.ts`

**Tests updated for intended behaviour changes:**
- Fast path means no model call for summaries and navigation.
- Sales now reduce stock.
- A sent recording now shows as "transcribing".
- Files: `tests/muyiwa/{agent,progress,workflow}.test.ts`, `tests/voice/agent.test.ts`, `supabase/tests/database/09_analytics.test.sql`.

## 7. Environment variables (Edge Function secrets)

All are optional. With none of the new ones set, Gemini alone answers, as before.

| Secret | Purpose |
|---|---|
| `GROQ_API_KEY`, `GROQ_MODEL` | Groq text fallback. Use a model id shown in your Groq console that supports JSON mode. |
| `GROQ_STT_MODEL` | Default `whisper-large-v3-turbo`. Voice fallback needs only `GROQ_API_KEY`. |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Second fallback. Use a `…:free` model under the default policy. |
| `AI_COST_POLICY` | `free_only` (default) or `budgeted`. |
| `OPENROUTER_BUDGET_USD` | Ceiling for `budgeted`, capped at 8. |
| `OPENROUTER_BUDGET_EXPIRES_AT` | Default `2026-12-19T16:00:00Z`. |
| `OPENROUTER_MAX_COST_PER_CALL_USD` | Reservation per call, default 0.01. |
| `AI_PROVIDER_ORDER` | E.g. `openrouter,groq` to swap fallback order. |

No secret is ever read by client code.

## 8. Manual setup and deployment order

1. Unzip over the project and run `npm install`.
2. Apply, in order, whichever of migrations **9–16** are not yet on MTA-Hackathon. Check first: I still don't know the remote state of 9–14.
   - Use `npm run db:push`, which is guarded to the MTA-Hackathon project, or paste each file into the SQL editor.
   - Migration 15 must precede 16.
3. Deploy the new function bundle with `npm run bundle:function`, then upload `build/muyiwa-function-bundle/muyiwa/index.ts`. **Order matters:** the new bundle needs migrations 15 and 16. The old bundle is refused by migration 15 but corrupts nothing.
4. Optionally set the Groq/OpenRouter secrets.
5. Deploy the frontend as usual.

## 9. Completeness

| Feature | State |
|---|---|
| Router, breaker, retry, budget, usage ledger | Complete in code; no real provider called |
| Groq/OpenRouter fallback, Whisper voice fallback | Complete in code; unverified until keys are set |
| Fast path (en/pcm) | Complete; rule coverage is deliberately narrow |
| Focus / pronouns / corrections / "another one" | Complete |
| Stop / abort / server cancellation | Complete in code; `req.signal` on Supabase's runtime unverified |
| Analysis redirect (pause → redirect → run) | Complete in SQL and engine; end-to-end path not run |
| Instruction queue with priority | Complete (client) |
| Talk over Muyiwa | Complete, opt-in; echo behaviour untested on real speakers |
| Inventory via Muyiwa, stock log, sale decrement and reversal | Complete |
| Debt reminder drafts (trader sends) | Complete |
| Insights panel | Complete |
| Streaming transcription or reply text | **Not implemented.** Providers are used request/response |
| Igbo/Hausa replies | Not available (understanding only, as before) |
| PlotWeaver | Not integrated (no API contract) |
| TTS Stage A (`muyiwa_tts`) | Still open: waiting for your diagnostic output |

## 10. Known risks and likely debugging points

- **`req.signal` on Supabase Edge.** If the runtime does not abort the request signal when the browser disconnects, Stop still silences speech and frees the UI, but the server finishes the turn. Watch the logs for `path: "interrupted"`.
- **Abort inside `supabase.functions.invoke`.** The `signal` option exists in the installed functions-js types; check that a Stop shows no error toast.
- **Fast-path false positives.** A rule can only match a whole short message, but watch for wrong customer names (e.g. a trailing word captured). Every write still shows a card first.
- **Name-matched stock decrement.** Only an exact or case-insensitive product name reduces stock. "Rice" will not reduce "Rice (50kg)", and nothing is matched by similarity.
- **Groq/OpenRouter JSON.** These run in JSON-object mode with our schema in the prompt. A weak model may produce invalid fields; the validator rejects them and the next provider is tried.
- **Breaker state on first run.** Until migration 16 is applied, the provider functions fail quietly and health is per-instance (fail open).
- **409 retries.** A correction sent during an analysis may show up to ~4 s of "Next up" while the old request parks the task.
- **Talk over Muyiwa** on laptop speakers may stop playback from echo; this is why it is off by default.
- **New Pidgin/Yoruba strings** (stock, reminders, interruptions) need native review.

## 11. Suggested manual test order

1. Apply the migrations and deploy the bundle, then sign in with a synthetic shop.
2. Type "Who owes me?" and "Today's sales". Expect the Instant badge.
3. Type "Sold 3 bags of rice to Juwon for 45k on credit". Check the card, then say "make it 4 bags": the card updates and the old card is cancelled. Then say "don't save that yet".
4. Repeat the sale and confirm it. Then try "add another one", and "How much does he owe?" (should resolve to Juwon).
5. Try "I received 10 bags of rice", confirm, then "check my stock", then record a rice sale and check that stock went down. Visit Customers & Stock → Stock.
6. Type "Remind Juwon to pay", edit the draft and press Open in WhatsApp (nothing is sent until you press send there).
7. Ask "Is this week better than last week?" and, while it runs, type "actually make it this month". Check the task panel and the reply.
8. Start a voice question and press **Stop** while it's understanding, then while Muyiwa is speaking.
9. Go to Summary → Insights.
10. Optional: set `GROQ_API_KEY`/`GROQ_MODEL`, temporarily set a wrong `GEMINI_API_KEY`, send a message and expect the backup badge. Then restore the key.
11. Live mode: turn on "Talk over" with headphones and speak while Muyiwa answers.
