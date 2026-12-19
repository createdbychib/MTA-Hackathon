# MTA — Multilingual Trader Assistant

MTA is a business platform for informal Nigerian traders. **Muyiwa** is the AI shop manager inside MTA. It understands English, Nigerian Pidgin and Yoruba.

> **Status: Phase 4 (Muyiwa).** Traders can talk to Muyiwa in English, Pidgin or Yoruba to record sales, expenses, repayments and customers, ask about balances and get summaries. Muyiwa uses Gemini through a Supabase Edge Function, and every financial write needs a tap on **Confirm**. See **[docs/MUYIWA.md](docs/MUYIWA.md)**.

## Stack

- Next.js 15.5 (App Router), React 19, TypeScript, Tailwind CSS v4, lucide-react
- Supabase Auth and PostgreSQL, using `@supabase/ssr` for cookie-based sessions
- Cloudflare Workers, using the OpenNext adapter (`@opennextjs/cloudflare`)
- Gemini (`gemini-3.8-flash` by default) via the official `@google/genai` SDK, called **only** from the `muyiwa` Supabase Edge Function

## Run locally

Requires Node.js 20.9 or newer.

```bash
npm install
cp .env.example .env.local   # then fill in your Supabase values
npm run dev                  # http://localhost:3000
```

Without `.env.local`, `npm run dev` opens in **preview mode**: you can browse the shell, sign-in is disabled and a banner says so. Production builds never allow unauthenticated access.

## Supabase setup

### 1. Project and keys
1. Create a project at supabase.com.
2. Copy the **Project URL** and the **publishable key** (`sb_publishable_…`) into `.env.local`. The legacy **anon** key also works.

**Never** put `GEMINI_API_KEY` or the service-role/secret key in `.env.local` or in any `NEXT_PUBLIC_` variable. The app refuses to start the Supabase client if a secret key is supplied as the public key.

### 2. Database: apply the migrations
The migrations are in `supabase/migrations/` and must be applied **in order** (0100 → 0900). All of them are additive. MTA uses its own Supabase project, **MTA-Hackathon**. Never apply them to another project, such as CloudChatApp.

**Option A — guarded script (recommended)**
```bash
npx supabase login
npx supabase init            # only if supabase/config.toml doesn't exist; keeps existing migrations
npx supabase link --project-ref <MTA-Hackathon project ref>
npm run db:push              # refuses unless the linked project is named "MTA-Hackathon"
```
The script reads the project's name from your Supabase account and aborts if it isn't `MTA-Hackathon`. It then shows a dry run and asks you to type the project name before applying anything.

**Option B — SQL Editor.** Open the **MTA-Hackathon** project and check its name in the top bar. Then, in SQL Editor, run each file in `supabase/migrations/` in filename order. Skip any file that was already applied: running one twice fails, with no data loss.

Then check the result:
- Dashboard → Advisors → Security Advisor should report no RLS errors for these tables.
- Dashboard → Table Editor should show 14 tables, each marked "RLS enabled": the 7 from Phase 2, the 5 ledger tables (`transactions`, `transaction_items`, `repayments`, `expenses`, `agent_activity`), `assistant_pending_operations` and `assistant_turns`.
- Keep Data API → Exposed schemas set to `public` only. Do **not** expose `private`.

### 3. Muyiwa (Edge Function)
```bash
npx supabase secrets set GEMINI_API_KEY=<key>                       # from Google AI Studio
npx supabase secrets set ALLOWED_ORIGIN=https://<your-app-domain>   # recommended
npx supabase secrets set GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts  # optional (this is the default)
npx supabase secrets set TTS_LANGUAGES=en                            # optional; languages Muyiwa may speak (default en)
npx supabase functions deploy muyiwa
GEMINI_API_KEY=<key> npm run eval:muyiwa                            # typed language + command cases
GEMINI_API_KEY=<key> npm run eval:muyiwa -- --audio samples/manifest.json   # real recordings
GEMINI_API_KEY=<key> npm run tts:muyiwa                             # listening test: writes samples/tts/*.wav
```
The frontend needs no new variables: it calls the function with the signed-in user's session.
If you deploy from the dashboard editor instead of the CLI, paste the single-file bundle (the editor can't see `supabase/functions/_shared`).

### Optional: adaptive speech routing

Off by default. To enable it, set `SPEECH_ROUTING=on` and `NAIJA_ASR_KEY` as Edge Function secrets. Before you rely on it, run `npm run eval:speech -- samples/speech/manifest.json` on real recordings. See [docs/SPEECH_ROUTING.md](docs/SPEECH_ROUTING.md). To rebuild the dashboard bundle, run `npm run bundle:function`; the output goes to `build/muyiwa-function-bundle/`.

### Talking to Muyiwa
The microphone is on every page. Speak naturally ("Mama Tunde bought three bags of rice for 150 thousand, she paid 100 thousand", "take me to my sales records", "how much did I make today?"). Nothing is sent until you stop: Muyiwa detects the end of speech on the phone (or tap Finish), then sends the whole recording once. Confirm a card by saying "yes, save it" (or "yes o, save am", "bẹ́ẹ̀ni, fi pamọ́") or tapping Confirm. Typing works too. While Muyiwa works, one bubble shows what he is actually doing ("Finding the customer…", "Preparing the sale…"), and after a spoken turn he reads his reply aloud (Play/Stop on every reply; the speaker button in the chat header switches voice replies between *when I speak*, *always* and *off*). Say "stop", "repeat that", "speak slower" or "don't speak". Details: [docs/MUYIWA.md](docs/MUYIWA.md#voice-replies-and-live-progress-phase-5).

### 4. Authentication settings
In Dashboard → Authentication:
- **URL Configuration.** Set the Site URL to `http://localhost:3000` (or your deployed URL). Add both `http://localhost:3000/auth/callback` and `https://<your-domain>/auth/callback` to Redirect URLs.
- **Email confirmation** is on by default. After registering, users see "check your email". The link returns them through `/auth/callback`, and they are then taken to onboarding. To skip confirmation while developing, turn off "Confirm email" under Providers → Email. The app handles both cases.

### Sign-up and onboarding flow
1. **Register** (name, email, password). Supabase Auth creates the user, and a database trigger creates the `profiles` row.
2. **Confirm email** (if enabled), then sign in.
3. **Onboarding** (`/onboarding`): the trader enters their name, business name and an optional business type. Clicking Continue calls `rpc('create_business')`, which creates the business and the owner membership in one transaction. Repeating the call is safe; it never creates duplicates.
4. The user reaches the app. Every app page checks on the server that the user has a business, and sends anyone without one back to `/onboarding`.

See **[docs/DATABASE.md](docs/DATABASE.md)** for tables, relationships and RLS rules.

### Recording money
- **Records → Sales / Expenses / Repayments:** each tab has a list and a **Record** button. Every form runs edit → review → confirm & save.
- **Nothing is shown as saved until the database returns the saved record.** Totals, balances and statuses on the success screen come from the database, not the browser.
- **Each form session gets one request key**, so double-taps, retries and lost connections never create duplicates.
- **Mistakes are fixed by reversing a record** (the ↶ button), with a reason. The original stays in the history.
- **Customers & Stock → a customer** shows their balance, sales and repayments, with shortcuts to record a repayment or a new sale.
- **Summary** separates revenue, cash received, credit given, expenses and outstanding debt. Profit stays unavailable until purchase costs are linked to sales.

### Tests
```bash
npm run test:unit                                       # money parsing/rounding (Node 22.6+)
npm run test:voice                                      # voice capture lifecycle (no browser needed)
PGHOST=localhost PGPORT=5432 PGUSER=postgres npm run test:muyiwa   # Muyiwa: typed + voice workflows on real Postgres
PGHOST=localhost PGPORT=5432 PGUSER=postgres npm run test:db       # pgTAP: migrations + 347 security/ledger/assistant tests
# or, with the Supabase CLI and Docker:
npx supabase start && npx supabase db reset && npx supabase test db
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Next.js dev server |
| `npm run build` | Next.js production build |
| `npm run lint` / `npm run typecheck` | ESLint and TypeScript checks |
| `npm run test:db` | Apply migrations to a throwaway local Postgres and run all pgTAP tests |
| `npm run test:unit` | Money parsing and rounding unit tests |
| `npm run test:voice` | Voice capture state machine and end-of-speech detection |
| `npm run test:analytics` / `npm run test:agent-ui` | Analytics logic / agent task view and links |
| `npm run eval:wake-field -- results.csv` | Score a hand-filled real-world wake-phrase session sheet (`docs/WAKE_EVALUATION.md`) |
| `npm run test:muyiwa` | Muyiwa unit, language-pipeline, workflow and voice tests (most need `PGHOST`) |
| `npm run eval:muyiwa` | Live evaluation against real Gemini (needs `GEMINI_API_KEY`; `-- --audio <manifest>` for recordings) |
| `npm run tts:muyiwa` | Listening test of Muyiwa's voice with real Gemini TTS; saves clips to `samples/tts/` and prints timings |
| `npm run typecheck:functions` | Type-check the Edge Function and tests |
| `npm run eval:wake` | Offline wake-phrase evaluation with synthetic voices (needs `espeak-ng`); see `docs/PROTOTYPE_1_1.md` |
| `npm run wake:assets` | Copy the ONNX Runtime files the wake phrase needs into `public/wake/ort` (runs automatically before `dev`, `build`, `preview`, `deploy`) |
| `npm run db:push` | Apply migrations to Supabase **only if** the linked project is MTA-Hackathon |
| `npm run preview` | Build for Cloudflare and run it locally in the Workers runtime |
| `npm run deploy` | Build for Cloudflare and deploy with Wrangler (run `npx wrangler login` first) |

## Cloudflare deployment notes

- This project uses **Cloudflare Workers with OpenNext**, not a static Pages export. Cloudflare now recommends OpenNext instead of the deprecated `next-on-pages`. A static export would break middleware-based auth and server rendering.
- Next.js is pinned to **15.5.x** because the adapter does not yet support Node.js-runtime middleware. Next 16's `proxy` runs on Node, so this project uses Edge middleware on 15.5.
- The local wake phrase loads `public/wake/*` (about 17 MB in total: ONNX Runtime wasm plus two small models). It loads only when a trader sets up or uses a wake phrase, and the browser caches it. Every file is under the Workers 25 MiB per-asset limit. See `public/wake/NOTICE.md` for licences.
- `NEXT_PUBLIC_*` values are inlined **at build time**. When you deploy, they must exist in the build environment: in `.env.local` for `npm run deploy`, or as build variables in Cloudflare Workers Builds.

## Project structure

```
src/
  app/
    (app)/            protected area (requires a business): assistant, records, customers (+ [id]), summary
    (auth)/           login, register
    onboarding/       business setup after sign-up
    auth/callback/    email-confirmation code exchange
    layout.tsx, globals.css (design tokens), page.tsx (→ /assistant)
  components/
    layout/           app shell, navigation, wordmark
    ui/               button, input, card, notice, empty state, tabs, page header
    auth/             auth provider (session state + sign-out), auth form, sign-out link
    onboarding/       onboarding form
    ledger/           sale/expense/repayment/reverse dialogs, submit hook (idempotency), badges
    muyiwa/           MuyiwaProvider (conversation + voice, mounted in the app shell) and VoiceDock (mic on every page)
    assistant/ records/ customers/ summary/   feature views
  lib/
    env.ts            env validation (rejects secret keys)
    supabase/         browser, server and middleware clients (typed with Database)
    data/             server-only reads: account context, catalog, ledger (history, balances, summary)
    ledger/shared.ts  labels, RPC result types, error mapping, Lagos dates
    money.ts          integer-kobo parsing/rounding/formatting (+ money.test.ts)
    utils.ts          cn(), formatKobo(), safeNextPath()
    voice/            recording session (state machine) and local end-of-speech detection
  types/              app types + database.ts (Supabase schema types)
  middleware.ts       session refresh and route protection
supabase/
  functions/muyiwa/   Edge Function entry (Deno) + Supabase store
  functions/_shared/muyiwa/  engine, planner, schema, money, customers, i18n, prompt, Gemini provider,
                      audio (voice request validation), confirmation (spoken yes/no), navigation (route allow-list)
  migrations/         ordered SQL migrations
  tests/database/     pgTAP security tests
scripts/db/           local test runner, Supabase stand-in (testing only), guarded push script
tests/muyiwa/         Muyiwa tests (fixtures, harness on real Postgres, voice workflows)
tests/voice/          voice capture tests (fake browser APIs)
samples/              how to record and evaluate real voice clips (recordings are git-ignored)
docs/DATABASE.md      schema and security documentation
docs/MUYIWA.md        AI architecture, model, tools, confirmation flow, security, test results
```

## Next milestone

- Apply migration 9, redeploy the function, and enable Realtime for the project; check live progress and spoken replies on a real Android phone and an iPhone.
- Run `npm run tts:muyiwa`, listen, choose the voice; have native speakers judge the Pidgin and Yoruba clips before enabling those languages.
- Record 20–40 real clips (English, Pidgin, Yoruba, mixed; in a noisy shop) and run the audio evaluation; get native-speaker review.
- Tune the end-of-speech timing on real phones if it cuts people off or waits too long.
- Then the visual experience.
