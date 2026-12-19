# Prototype 1.2 — integration validation and field readiness

Date: 2026-12-18 (Lagos). Scope: validate 1.2 as an integrated app. No new features.

## Read this first: what the test environment was

| Needed | Available | Consequence |
|---|---|---|
| Gemini API key | **No** (`GEMINI_API_KEY` absent; Google API returns 403 through the sandbox proxy) | **No real-provider evaluation was possible.** Nothing below is Gemini evidence. |
| NaijaLLM ASR | No key, host not reachable | The audio → ASR → engine path was **not exercised**. |
| Supabase stack | Docker registry and GitHub releases blocked; no Deno | Edge Function never booted under Deno. |
| Real microphone / human speech | No | All voice results are **synthetic** (Chrome fake-device stream). |

To still test the app end to end I built a **local stand-in** (`scripts/e2e/`): real PostgreSQL 16 with all 14 migrations and real RLS, behind a small HTTP/WebSocket layer that speaks the subset of Supabase Auth, PostgREST, RPC, Realtime and `/functions/v1/muyiwa` that the app uses. The function runs the real `parseRequest/handleMessage/handleDecision/handleResumeTask` code. Only the language model is replaced, by a rule-based `DemoProvider`. **It is not Supabase and not Gemini.** It proves the app, the engine and the database work together; it says nothing about Gemini's extraction quality, latency or rate limits.

Reproduce:
```
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data -o '-p 5433 -k /tmp/pg' -l /tmp/pg/server.log start"
export PGHOST=/tmp/pg PGPORT=5433 PGUSER=postgres
E2E_FRESH=1 E2E_STEP_DELAY_MS=1500 node --experimental-strip-types --no-warnings scripts/e2e/run-stack.ts &
set -a; . ./.env.e2e; set +a; npx next dev -p 3100 &
node scripts/e2e/analytics.mjs [--mobile]; node scripts/e2e/agent.mjs [--mobile]
node scripts/e2e/analytics-states.mjs [--mobile]; node scripts/e2e/recovery.mjs [--mobile]; node scripts/e2e/voice.mjs; node scripts/e2e/forecast.mjs [--mobile]
node --experimental-strip-types --no-warnings scripts/e2e/integrity.ts
```
Seed data and the hand-calculated expectations live in `scripts/e2e/seed.ts` and `integrity.ts`.

## 1. Browser verification (real Chrome, desktop 1360×860 and mobile 390×844)

| Suite | Desktop | Mobile |
|---|---|---|
| Analytics workspace (`analytics.mjs`) | 30/30 | 30/30 |
| Agent analysis cards and controls (`agent.mjs`) | 30/30 | 30/30 |
| Crash/interruption recovery (`recovery.mjs`) | 10/10 | 10/10 |
| Forecast with 12 weeks of history (`forecast.mjs`) | 4/4 | 4/4 |
| Voice (`voice.mjs`, synthetic) | 24/24 combined | |

Covered by interaction: KPIs against hand-calculated values; period presets; comparison; customer and product filters; custom and reversed date ranges; drill-down; Owe-you tab; CSV content; save, open, rename, delete; double-click save creates one report; insufficient-history forecast message (8 complete weeks needed); working forecast; the agent analysis card with progress, pause, resume, cancel, "Open in Analytics" (period carried over) and "Keep tracking this"; refresh mid-task; one provider call per message; general and live-info routes (live info honestly says it cannot look up). No console errors.
Not verified: stale-data and network-error banners in the analytics workspace (no deterministic way to provoke them here).

## 2. Real-provider evaluation

**Not performed.** No credentials, no network route. The 280 muyiwa tests and the e2e suites use scripted providers. Before any claim about Gemini, run with a real key: (a) 30–50 English/Pidgin/Yoruba analysis phrasings through the `analyze` and `live` intents, (b) count schema rejections and fallbacks, (c) measure p50/p95 latency and 429 rate against the ~15 RPM free tier (a 5-step task makes one extraction call plus narration calls).

## 3. Agent-task reliability (database + browser)

Verified: lifecycle received→…→completed; cancel (cooperative with live lease, immediate otherwise); cancelled tasks cannot be resumed, claimed or advanced; completed tasks stay completed; failed→new task allowed; 8 parallel claims yield exactly one winner; lapsed lease is taken over with a `recovered` event and no step is re-executed; double-click and 8-parallel saves are idempotent; one user cannot read, control or claim another's task; ledger unchanged by tasks.
Known behaviours (documented, not fixed):
- A worker that calls `finish("completed")` after a cancel request was recorded completes (it had already produced results).
- `agent_task_claim` clears a pending control, so a cancel request issued while the worker was dead is lost on resume. The UI Cancel button works on interrupted tasks and covers the case.

## 4. Financial and database integrity

- pgTAP: **582/582** across 11 files.
- HTTP integrity suite with real RLS (`integrity.ts`): **88/88** — isolation across 15 tables and 8 RPCs, anon denied, aggregates against independent hand calculations (30-day revenue ₦8,500; cash ₦7,000; expenses ₦4,500; operating result ₦4,000; receivables ₦1,500; gross profit ₦900 on ₦5,900 covered = 69.4%), reversed sales/expenses/repayments excluded, empty business, date boundaries, Lagos date used where UTC is a day behind, duplicates.
- No financial calculation was changed to make a test pass.

## 5. Voice (synthetic only)

Verified in Chrome with a fake microphone: no mic access on load; exactly one track on tap; Cancel releases the mic; permission denied gives a clear message; headset disconnect mid-recording now stops capture, discards audio and says nothing was sent; button usable afterwards.
`npm run eval:wake` (espeak-synthesised voices, **not humans**): enrolled voice 0 false rejects of 25, 0 false accepts of 29; other synthetic voices saying the phrase woke it 4 of 5 times (the en-gb-scotland voice missed). These numbers say nothing about real-world accuracy, noise, accents or distance. Run `npm run eval:wake-field` with real people before any accuracy claim.
Not browser-verified: wake-listener behaviour on headset disconnect (needs a loaded wake model; covered only by logic and unit tests), immediate request after wake, pre-roll, return-to-sleep with a real speaker.

## 6. Defects found and fixed

| # | Defect | Fix |
|---|---|---|
| 1 | `analytics_transactions` with NULL kind silently returned zero rows (`NULL NOT IN` bypassed validation) | Migration 14 + pgTAP file 11 (test proven to fail on old wrapper) |
| 2 | Chart y-axis ticks like ₦1.3k/₦3.8k | Round ticks |
| 3 | Mobile bottom nav wrapped to two rows; mic overlapped Analytics | 5 columns |
| 4 | Mobile filters filled the first screen | 2-column filter grid |
| 5 | Stock/Forecast/Saved tabs unreachable at 390px | Scrollable tab strip that scrolls the selected tab into view |
| 6 | Raw note codes (`gross_profit_partial`) shown to users | Mapped to wording; unknown codes dropped |
| 7 | Task card header crushed on mobile | Wrapping header |
| 8 | Crashed worker left a task showing "running" forever | Interrupted state after 90 s without update, with Resume and Cancel |
| 9 | Raw step ids shown for unknown steps | Generic label |
| 10 | "1 days" | Pluralisation |
| 11 | Headset unplugged: UI stayed "Listening…" with a running timer | `mic_disconnected` error, recorder torn down |
| 12 | Wake listener kept "listening" on a dead track | `MicEndedError` surfaced as a wake error |
| 13 | After a failed voice turn, the dock error card covered the mobile mic button | Dock raised above the mic block on the chat page (visually confirmed) |

Test-harness mistakes (not app bugs) are recorded in the engineering journal.

## 7. Remaining limitations and unfinished requirements

1. Gemini and NaijaLLM integrations untested (above). The audio → ASR path is unexercised.
2. The function bundle (`build/muyiwa-function-bundle`) has never booted under Deno or on real Supabase.
3. Migrations 9–14 are **not applied** to the remote project; nothing was deployed.
4. Voice-based task modification and queueing are **not implemented** (the `relation` field exists in the database only).
5. Pidgin and Yoruba strings, including the new interruption and microphone-disconnect wording, are unreviewed by native speakers (tone marks especially).
6. `muyiwa_tts` error from earlier sessions is unresolved and was not re-tested (needs real Gemini TTS).
7. Wake accuracy, false-wake and missed-wake rates are measured only on synthetic speech.
8. Finish-after-cancel and lost-cancel-on-resume behaviours (section 3).
9. Analytics stale/error banners not exercised in a browser.

## 8. Deployment readiness

- **Ready for a staging deployment** (new Supabase project, not production): migrations apply cleanly in order, 582 database tests and 88 RLS/integrity checks pass, UI verified on desktop and a 390px viewport, build and function bundle succeed.
- **Not ready to be called field-ready.** Blocking before field use: run migrations on a staging Supabase and confirm the bundle boots; one real-key Gemini evaluation (section 2); one real NaijaLLM audio round trip; wake evaluation with real people on a real phone; native review of Pidgin/Yoruba text; test on a physical Android/iOS device (all mobile results here are an emulated viewport).

## 9. Prototype 1.3 (after the above)

Keep the three engines separate behind narrow interfaces: voice (audio, wake, ASR/TTS) emits text turns; agent (planning, task lifecycle) consumes turns and emits task events; business intelligence (SQL-backed analytics) exposes read-only typed functions. Gemini only extracts intent and narrates grounded facts. 1.3 candidates in order: staged real-provider evaluation, voice-driven task controls with queue/modify, proactive alerts built on saved reports.
