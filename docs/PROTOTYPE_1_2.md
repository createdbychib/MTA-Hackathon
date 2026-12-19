# Prototype 1.2: agentic intelligence, business analytics and task execution

Three layers, kept apart:

| Layer | Does | Never does |
| --- | --- | --- |
| **Intelligence** (Gemini) | Chooses the intent and an *analysis spec* (kind, period preset, comparison) in the same single extraction call; optionally words an explanation of figures it was given | Calculates, reads the database, supplies a number, decides what happened |
| **Execution** (code + PostgreSQL) | Validates the spec, expands it into at most 4 read-only analytics steps, runs them as allow-listed RPCs, checkpoints each step, checks any model wording against the facts | Writes financial records from an analysis |
| **Experience** (UI) | Shows the plan, steps the database recorded, controls, cards, links | Invents progress: every line comes from a database row or a backend progress event |

*Gemini decides what needs to happen, the execution layer establishes what actually happened, and the interface communicates that truthfully.*

## What was built

### Analytics (migration 12, `/analytics`)
- Aggregation happens in SQL (`analytics_overview / timeseries / products / customers / inventory`); the browser only draws. Revenue, cash received, expenses, receivables are distinct measures. "Operating result" is revenue − expenses and is **never called profit**. Gross profit appears only for sale lines linked to a product with a known cost, with the coverage percentage shown. Sales do not reduce stock in this app, so stock figures are the trader's own counts.
- Date ranges (presets and custom), comparison (previous period, same period last year), customer/product filters, drill-down to the records behind a figure, CSV export, loading / empty / error / stale states, charts with a table view.
- Saved reports store **definitions** (validated in SQL); an optional snapshot stores the figures as of a time and says so. Create / rename / refresh / delete via idempotent RPCs.
- Forecasting (`supabase/functions/_shared/muyiwa/analytics/forecast.ts`): moving average or simple exponential smoothing, chosen by backtest error; 80 % interval; refuses (`insufficient_history`, `no_activity`) below 8 weeks / 4 months of history. The method and the history used are shown.

### Agent tasks (migration 13)
- Gemini returns `intent: analyze` with `analysis {kind, period, compare, horizon, product, topic, relation}`. Code validates it (`agent/analysis.ts`), plans steps (`agent/steps.ts`), runs them (`agent/run.ts`) against a durable `agent_tasks` row with start / checkpoint / finish / control / claim RPCs, a 60 s lease and idempotency by turn id.
- Kinds: period summary, period comparison, who owes most, restock list, expense change, inactive customers, forecast, business impact, restock advice.
- Wording is deterministic (English, Pidgin, Yoruba) by default. For `expense_change`, `business_impact` and `restock_advice` the model may narrate; every number in its text must appear in the facts (kobo are renamed `*_naira` for the model, `groundNarrative` rejects anything ungrounded) or the deterministic text is used instead. Outside developments are labelled "general reasoning", apart from the figures.
- **Pause / Cancel / Resume.** The control is honoured at the next checkpoint; steps already finished are kept; nothing is rolled back (nothing was written). Typed or spoken "pause", "cancel that", "resume" work only when a task exists. A paused task survives reload (it is re-read on reconnect).
- **Visible work.** `AgentTaskPanel` lists the task's *planned* steps from the database: waiting, current, done. Realtime `task` events are de-duplicated by `seq`; the pause/cancel buttons say "at the next step" while a stop is pending.
- **Results.** The answer card states the period, comparison and caveats, links to "Open in Analytics" (view and dates only, never amounts, re-validated by the page) and offers "Keep tracking this" (saves a definition after an explicit click).
- **Live information** (`LIVE_INFO_ENABLED=true`, default off): a question the model marks `live` is answered through Gemini's Google Search tool on the server. The reply card says "Looked up online", when, and lists the sources. Off, or on but failing: Muyiwa says it cannot check; the model's own guess is never used.
- **Wake phrase + request in one breath.** While sleeping, a second segmenter follows the whole utterance (bounded to 20 s, in memory, dropped at its end). If the wake phrase matched and more speech than the phrase followed, that single utterance is sent as the next voice request (WAV, 16 kHz, now accepted by the function; the prompt tells the model to ignore the greeting). Only the phrase: nothing is sent.

### Cost and observability
`agent_tasks.metrics` per task: kind, steps, tool_ms, total_ms, narration (yes/no), model_ms, tokens in/out, failure. Live search adds `live_ms, live_ok, live_sources, live_tokens_*` to the function's structured log line. The extraction call count is unchanged: one per turn.

## Files
New: `supabase/migrations/20261217003000_analytics.sql`, `…004000_agent_tasks.sql`; `supabase/functions/_shared/muyiwa/analytics/*`, `…/agent/*`; `supabase/tests/database/09_analytics.test.sql`, `10_agent_tasks.test.sql`; `src/lib/analytics/*`, `src/components/analytics/*`, `src/app/(app)/analytics/page.tsx`; `src/lib/muyiwa/agent-task.ts`, `src/components/muyiwa/agent-task-panel.tsx`; `src/lib/voice/preroll.ts`; `scripts/wake-protocol.ts`; `public/_headers`; docs; tests `tests/analytics`, `tests/agent`, `tests/muyiwa/{agent,live}.test.ts`, `tests/voice/{preroll,wake-protocol}.test.ts`.
Changed: Muyiwa engine / planner / schema / prompt / types / gemini / i18n / audio, `supabase/functions/muyiwa/{index,store}.ts`, `muyiwa-provider.tsx`, `assistant-chat.tsx`, `muyiwa-cards.tsx`, `tasks.ts`, `wake-runtime.ts`, `database.ts`, navigation and i18n strings.

## Environment variables
New: `LIVE_INFO_ENABLED` (Edge Function secret; `true` to allow live lookups; default off). No new keys: live lookups reuse `GEMINI_API_KEY`, server-side. No new npm dependencies.

## Deployment
1. `npm run db:push` (guarded to the MTA-Hackathon project). Pending on the remote database: migrations 9, 10, 11, 12, 13.
2. `npm run bundle:function`, deploy `build/muyiwa-function-bundle/muyiwa` as the `muyiwa` function.
3. Optional: `supabase secrets set LIVE_INFO_ENABLED=true`.
4. `npm run deploy` (Cloudflare). `public/_headers` caches `/wake/*` for a day.

## Tests (this workspace, 17 Dec 2026)
| Suite | Result |
| --- | --- |
| pgTAP (`npm run test:db`, 10 files) | 577 / 577 |
| Muyiwa on real PostgreSQL with scripted providers | 280 / 280 |
| Voice, wake, pre-roll, field-protocol maths | 114 / 114 |
| Analytics (forecast, workspace logic) | 23 / 23 |
| Agent UI logic (task view, links, wording coverage) | 8 / 8 |
| Money unit tests | 8 / 8 |
| `tsc` (app and functions), ESLint, Next build, OpenNext build, function bundle | pass |

**Not tested, and therefore not claimed:**
- No browser run of the new UI (analytics workspace, task panel, cards): only type-check, lint, build and logic tests.
- No real Gemini calls: narration, extraction of the new `analyze`/`live` fields and Google Search grounding were exercised with scripted providers only. Run `npm run eval:muyiwa` with a key before trusting the intent choice.
- No real devices, voices or microphones. Whether the wake model recognises the phrase inside a longer utterance, and the miss and false-wake rates, are **unmeasured**; `docs/WAKE_EVALUATION.md` is the protocol. Pre-roll logic (segmentation, bounded memory, matching a wake to its utterance, WAV) is unit-tested.
- The function bundle was built but not booted under Deno in this session (Deno is not installed here).
- Migrations 12 and 13 are tested on local PostgreSQL only.

## Performance notes
- Wake engine: 14.8 MB WebAssembly (3.8 MB gzip) + 2.4 MB of models (1.8 MB gzip). It is the smallest ONNX Runtime web build shipped in the installed package (the others are 18–30 MB). It loads only when a trader has a wake phrase and Live Mode sleeps, or during enrolment, and once per page. Browser timing marks `mta-wake-engine-start` / `mta-wake-engine-load` are recorded for measurement on real devices; no load time has been measured yet.
- Analytics queries are single aggregate SQL calls per view; no performance test on large data sets was run.

## Limitations
- `relation: queue | modify` (adding to or changing a running task by voice) is stored but the engine does not act on it. The database supports queued tasks; the client queues typed messages sent while busy.
- Forecasts use only the trader's own history; no seasonality model.
- The new interface strings in Pidgin and Yoruba need review by native speakers; some of the live/task labels in `tasks.ts` are written without tone marks.
- Live information depends on Gemini's search tool being available on the configured model and key.
