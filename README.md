# MTA — Multilingual Trader Assistant

> **A floating AI agent for Nigerian market traders.** Muyiwa speaks English, Nigerian Pidgin and Yoruba, logs sales, expenses, debts and repayments, pulls up or reverses records, runs multi-step analysis, answers general and live questions, and interprets between English and Yoruba, by voice or text.

Built solo by Chibuike Ubosi ([@createdbychib](https://github.com/createdbychib)) for **Kwara AI Summit 2.0**.

- **Demo:** screen recording (≤ 2 min): `<paste video link here>` — the app is not hosted publicly because it needs a sign-in and a Supabase project.
- **All data in the demo, the video and this repository is synthetic.** No real trader data and no API keys are in the code.

---

## 1. The problem

Millions of informal traders in Nigeria run their business from memory, a notebook or WhatsApp. They lose track of who owes them, what they spent and whether stock will last, and most business software assumes English, typing and a desk. MTA meets them where they are: speak naturally in English, Pidgin or Yoruba on a phone, and the business is recorded correctly.

## 2. What it does

**Muyiwa**, the AI shop manager, floats on screen as a draggable bubble (drag it anywhere, flick it to an edge, tap it to talk or to interrupt it).

| Capability | Example |
| --- | --- |
| Record by voice or text | "Mama Tunde bought three bags of rice for 150 thousand, she paid 100 thousand." |
| Pull up records and answers from the ledger | "Who owes me money?", "How did yesterday go?" |
| Reverse a record safely | "Can you remove the expense? I made an error." (original kept, marked reversed) |
| Separate questions from instructions | A question never writes; "can you remove…" is a request; "I sold…" is a record |
| Multi-step analysis | "How did yesterday go, who owes me most, will my rice last?" runs three chained read-only steps with real progress, and can be paused, stopped or redirected |
| General and live questions | Answers reasoning, arithmetic, translation and advice; weather and news use Gemini search (labelled "not from your records") |
| English ⇄ Yoruba interpreter | Turn-based buyer–seller interpreter with replay, fix and "draft a sale" hand-off |
| Memory | "Remember that…", past conversations (History page), business context |
| Home dashboard | Yesterday's sales, cash vs credit, collected, still owed, 7-day chart, stock outlook |
| Works the page itself (Skydive-style) | "Scroll down", "tap the Expenses tab", "open the first sale", "where is Record sale?", "search for Juwon": Muyiwa reads what is on the page (buttons, tabs, fields, rows), glides his own cursor there, rings it and acts. A touch or Esc twice stops him. |
| Data comes to you | "Open records", "show my stock", "pull up my debtors": the data lands in Muyiwa's bubble row by row on whatever page you are on, straight from the database, with "Open the full page" if you want it. |
| Market-noise filter (offline) | On-device RNNoise neural denoiser (WebAssembly, MIT) plus speech-band filters and compression. The recording and end-of-speech detection both hear the cleaned sound; nothing extra leaves the phone. |
| Interruptible voice | Tap the bubble to stop speech or work and talk; talk-over (barge-in) in Live mode |
| Other languages (beta) | Hausa, Igbo and other languages are understood on a best-effort basis; replies stay in English, Pidgin or Yoruba |

Languages: **built and tested for English, Pidgin and Yoruba.** The underlying model can follow other languages on a best-effort basis; that is not tested and replies and interface are localised only for the three.

## 3. Why it is an agent

Muyiwa does not just chat. It decides, plans, uses tools and checks results:

1. **Understands intent.** One model call classifies the message (record, question, reverse, analyse, remember…) and extracts structured fields.
2. **Plans with tools.** A deterministic planner turns the intent into a *priced pending operation* by calling allow-listed database functions (find customer, price a sale, locate the record to reverse). The AI never writes SQL.
3. **Acts with consent.** A clear instruction to record counts as authorisation and is saved through the same confirm function as the Save button; hedges, questions, drafts, new customers, large amounts and unclear audio stop at a confirmation card.
4. **Verifies.** A save is reported only after the database confirms it. If the save fails, the card stays with a visible failure.
5. **Runs long tasks.** Analysis runs as durable tasks with checkpoints, stop, pause, resume and redirect.
6. **Stays interruptible.** Requests are abortable; a new instruction can pre-empt the current one.

### Financial integrity (the AI is never the source of truth)

- AI interprets and extracts. **PostgreSQL functions perform every calculation and financial write**, in integer kobo.
- Idempotency keys prevent duplicate transactions; confirmations are single-use.
- Corrections reverse a record (who, when, why); the original is kept. Nothing is deleted.
- Row Level Security isolates each business. Owner-only functions guard reversals.
- API keys live only in Edge Function secrets, never in frontend code or browser storage. Language, cookies and local storage never decide access.
- Muyiwa never sends a message to a customer automatically.

## 4. Architecture

```
Browser (Next.js 15 / React 19 / TS / Tailwind v4, Cloudflare Workers via OpenNext)
   │  signed-in Supabase session
   ▼
Supabase Edge Function "muyiwa"
   ├─ provider router: Gemini → (optional) OpenRouter, with budget, breaker and honest "degraded" replies
   ├─ engine → planner → prepared operation
   └─ speech: Gemini audio / NaijaLLM ASR (Yoruba) / Gemini TTS
   ▼
Supabase PostgreSQL (RLS)  ← authoritative calculations and writes (RPC functions)
```

Key code: `supabase/functions/_shared/muyiwa/` (engine, planner, prompt, schema, autosave, i18n), `supabase/migrations/` (18 ordered migrations), `src/components/muyiwa/muyiwa-orb.tsx` (floating agent), `src/lib/ui/orb-physics.ts` (drag, momentum, spring). More: [docs/MUYIWA.md](docs/MUYIWA.md), [docs/AGENT.md](docs/AGENT.md), [docs/DATABASE.md](docs/DATABASE.md), [docs/PROTOTYPE_1_6.md](docs/PROTOTYPE_1_6.md).

## 5. How I used AI agents

**Tools and agents used**

- **Claude (Anthropic), via the Claude app:** architecture, full-stack coding, database migrations, tests and debugging.
- **Gemini:** research (in Google's tools) and, inside the product, intent extraction, general answers and speech.
- **ChatGPT:** reasoning and second opinions on design decisions.
- **OpenRouter:** fallback model provider. (The code also contains an optional Groq adapter; it is off unless a key is configured.)
- **NaijaLLM:** Nigerian-language speech recognition (attribution required by their terms).
- **Supabase** (Auth, Postgres with RLS, Edge Functions) and **Cloudflare**.

**Method — HIST (Human-Influenced Self-Training).** I do not accept an agent's first answer. I run it, find where it is wrong, then **show the agent what it got wrong and how it should reason about it** and let it produce the next version. Each loop leaves the agent with sharper constraints, and the second and third versions are consistently far better than the first. Examples from this project:

| What the agent first produced | How I caught it | What I showed it | Result |
| --- | --- | --- | --- |
| Every record stopped at a card that needed a tap; "save this" after any other reply did nothing | Using the app by voice | "A clear instruction to record counts as authorisation" | Save-on-instruction through the same confirm function, with failed saves kept visible |
| Full-width Live panel | Screenshots of the real app | Muyiwa must float like a bubble you can place anywhere | Draggable bubble with momentum and edge snap |
| "Can you remove the expense?" → "I can't do that." | Screenshot of the failure | A trader must be able to undo a mistake; questions must be told apart from requests | Reverse-record operation and question-vs-request rules |
| "What is the weather today?" → "I can't look up current information." | Screenshot | An agent should answer general and live questions | Live lookups and general answers, labelled |
| Database permission error in production logs (`service_role` grants) | Read the stage-tagged error logs | Pasted the log line | Migration 8 fixing grants |

**How the agents' work was checked**

- **~1,200 automated checks:** 688 pgTAP database tests (RLS, ledger, idempotency, reversal), 319 Muyiwa engine/workflow tests on real PostgreSQL, 116 voice tests, 35 analytics, 20 agent-UI, 8 money tests. Type-check, lint and production build are clean.
- **Rollback scripts** for migrations 17 and 18 are applied → rolled back → re-applied on a scratch database.
- **Browser checks** in real Chrome at phone size (drag, snap, panel, fixed bottom bar) against a local stand-in for Supabase.
- **Rules I set for the agents:** no invented test results, no claiming real-device testing from simulated runs, never modify applied migrations, never touch production data.

## 6. Open-source code and APIs used

Next.js, React, Tailwind CSS, lucide-react, geist (fonts), `@supabase/supabase-js` and `@supabase/ssr`, `@google/genai`, OpenNext for Cloudflare (`@opennextjs/cloudflare`), ONNX Runtime Web (MIT) and openWakeWord feature models (Apache-2.0) for the optional local wake phrase (see `public/wake/NOTICE.md`), pgTAP and Playwright for tests. `@sapphi-red/web-noise-suppressor` (MIT; RNNoise) for the offline noise filter. APIs: Gemini API, OpenRouter, NaijaLLM ASR, Supabase, Cloudflare.

## 7. Honest status

- Tested on **local PostgreSQL 16 and a local stand-in for Supabase**, with a rule-based stand-in for the language model in browser tests. The real Gemini behaviour (question-vs-request judgement, live lookups, Yoruba quality) depends on live runs and should be checked in the demo recording.
- Pidgin and Yoruba wording still needs native-speaker review. Yoruba speech output needs a Yoruba-capable provider; Gemini TTS does not cover Yoruba.
- Dragging was verified with a simulated mouse; real touch-device and microphone behaviour (echo, barge-in) are untested.
- Weather and news lookups may be limited by free-tier quota; Muyiwa says so instead of guessing.

## 8. Run it

Requires Node.js 20.9+ and a Supabase project of your own.

```bash
npm install
cp .env.example .env.local      # fill in your Supabase URL and publishable key (never a secret key)
npm run dev                     # http://localhost:3000
```

### Database
Apply `supabase/migrations/` **in filename order** (18 files) to your own Supabase project, either with `npm run db:push` (a guarded script that refuses to run unless the linked project is named `MTA-Hackathon`) or by pasting each file into the SQL Editor. Applying a file twice fails without data loss. Rollback scripts are in `supabase/rollbacks/`. Synthetic demo data for a full showcase: `supabase/demo/seed_demo_full.sql` (three weeks of sales, debts, repayments, expenses and low stock; edit the email at the top, run in the SQL Editor).

### Edge Function (the AI)
```bash
npx supabase secrets set GEMINI_API_KEY=<key>
npx supabase secrets set ALLOWED_ORIGIN=https://<your-app-domain>
# optional: OPENROUTER_API_KEY, NAIJA_ASR_KEY, SPEECH_ROUTING=on, TTS_LANGUAGES, LIVE_INFO_ENABLED=false
npx supabase functions deploy muyiwa
```
If you deploy from the dashboard editor (it cannot see `_shared/`), build one file with `npm run bundle:function` and paste `build/muyiwa-function-bundle/muyiwa/index.ts`. Never put `GEMINI_API_KEY` or the service-role key in `.env.local` or any `NEXT_PUBLIC_` variable.

Authentication: in Supabase → Authentication → URL Configuration, set the Site URL and add `/auth/callback` to Redirect URLs.

### Tests
```bash
npm run test:unit && npm run test:voice && npm run test:analytics && npm run test:agent-ui
PGHOST=localhost PGPORT=5432 PGUSER=postgres npm run test:muyiwa   # real PostgreSQL
PGHOST=localhost PGPORT=5432 PGUSER=postgres npm run test:db       # pgTAP
npm run typecheck && npm run lint && npm run build
```

### Deploy (frontend)
Cloudflare Workers with OpenNext (`npm run deploy`, after `npx wrangler login`). Next.js is pinned to 15.5.x for adapter compatibility; `NEXT_PUBLIC_*` values are inlined at build time.

## 9. Repository map

```
src/app/            routes: home, assistant, records, customers, summary, history, interpreter, settings
src/components/     muyiwa (floating agent), assistant cards, ledger dialogs, layout, ui
src/lib/            money (integer kobo), supabase clients, voice, audio cues, orb physics
supabase/           functions (Edge Function + shared engine), migrations, rollbacks, demo seed, pgTAP tests
tests/              Muyiwa, voice, analytics, agent-ui tests
scripts/            db test runners, guarded push, browser checks against a local stand-in
docs/               architecture, database, per-prototype reports
```

## 10. Next

Run the audio evaluation on real Nigerian recordings, get native-speaker review of Pidgin and Yoruba, add a Yoruba-capable voice, and field-test on real phones with real traders (with consent and real, not synthetic, data kept private).
