# Muyiwa: AI shop manager

> Reply language is locked per conversation: see [LANGUAGE.md](LANGUAGE.md). Speech routing: [SPEECH_ROUTING.md](SPEECH_ROUTING.md).

Muyiwa is MTA's conversational assistant. The AI model has one job: **understand** what the trader said and turn it into a strictly validated structure. It never calculates money, never writes records and never answers from its own knowledge.
- Every number a trader sees comes from PostgreSQL.
- Every financial write needs a tap on **Confirm**.
- Every write runs through the same Phase 3 functions used by the Records screen.

## Architecture

```
Browser (Assistant view)
  └─ supabase.functions.invoke("muyiwa", { action, … })   ← user's JWT, no keys
Supabase Edge Function  supabase/functions/muyiwa
  1. Verify JWT → user; load business from business_members (never from the request)
  2. Rate limit (15 msgs/min/user); persist the trader's message
  3. Deterministic shortcuts (no AI call): "cancel", tapped choices ("1", "Yes, add …"),
     a bare amount answering "How much did she pay?" ("20k")
  4. Gemini: intent extraction → JSON (responseJsonSchema) → strict server validation
  5. Planner (deterministic):
       read intents  → user-scoped RPCs (get_customer_balance, get_business_financial_summary, …)
       write intents → resolve customer / sale, check required fields
                        ├─ missing/ambiguous → clarification question (+ quick replies)
                        └─ complete → assistant_prepare_operation()  (DB validates & prices; writes nothing)
  6. Reply text from fixed templates (en / pcm / yo) filled with database values
Trader taps Confirm → { action: "confirm", operation_id }
  └─ assistant_confirm_operation(id): owner + expiry + single-use checks, then
     record_sale / record_repayment / record_expense with the STORED parameters and idempotency key
```

**Code:** `supabase/functions/_shared/muyiwa/`
- `engine.ts` handles requests and turns.
- `planner.ts` turns an extraction into an action.
- `schema.ts` holds the JSON schema and validator.
- `money.ts` normalises Nigerian amounts.
- `customers.ts` matches names to customers.
- `i18n.ts` holds the reply templates.
- `prompt.ts` and `gemini.ts` handle the model.

The provider sits behind `IntentProvider`, so another LLM can be added without touching the rest.

## Model

- **Default:** `gemini-3.8-flash`, the current stable Gemini Flash model according to Google's model list (stored copy dated 2 November 2026).
- **Why Flash:** low latency and cost suit short, structured extraction. Thinking is set to `LOW` because the task is classification and extraction, not reasoning.
- **To change it:** set the `GEMINI_MODEL` secret. The ID is written in exactly one place (`DEFAULT_GEMINI_MODEL` in `gemini.ts`).
- **API:** the official `@google/genai` SDK (v3.10.0) with `responseMimeType: application/json` plus `responseJsonSchema`, a 12-second abort timeout and 2048 maximum output tokens.
- Check the model ID against Google's current list before the demo. Models are retired over time, and an outdated ID shows traders "can't reach my language service".

## Structured extraction (`schema.ts`)

The model returns these fields:
- `language` (`en`, `pcm`, `yo` or `mixed`)
- `intent` (one of 18)
- `customer_name`, `customer_phone`
- `items` (each with `description`, `quantity`, `unit`, `unit_price`)
- `total_amount`, `amount_paid`
- `payment` (`full`, `none`, `partial` or `unknown`)
- `amount` (for an expense or repayment)
- `expense_category`, `expense_description`, `sale_reference`

Every money value is `{ naira, text }`, where `text` is **the trader's exact words**.

**Validation is strict.** Wrong types, unknown intents or categories, negative or oversized amounts, more than 20 items and over-long strings are all rejected. Unknown keys such as `business_id` or `sql` are dropped. A malformed response is retried **once**; other failures are not retried.

**Amounts are never taken on trust:**
- If the trader's own words contain digits ("85k", "₦85,000", "1.5m", "85 thousand"), MTA parses them itself. If the model's number disagrees, Muyiwa asks instead of guessing.
- Amounts said only in words (for example Yoruba "egberun marundinlaadorun") are taken from the model, but **flagged on the confirmation card** ("₦85,000 — understood from …") for the trader to check.
- Line totals and sale totals are computed by PostgreSQL (`validate_sale_input`). "Two bags of rice for 85k" becomes 2 × ₦42,500 only when that divides exactly; otherwise it becomes one line carrying the exact total.

## Tools (what Muyiwa can do)

The store only lets Muyiwa call this list of functions (`ALLOWED_RPCS`). Nothing else is reachable, and no SQL ever is.

| Requested tool | Implemented as |
| --- | --- |
| create_customer | `assistant_prepare_operation(kind: customer)`, then confirm. Refuses duplicates (case-insensitive). |
| search_customers | `get_customer_balances` plus deterministic matching |
| get_customer_details / get_customer_balance | `get_customer_balance` |
| get_customer_history | `get_transaction_history(customer)` |
| prepare_cash_sale / prepare_credit_sale | `assistant_prepare_operation(kind: sale)`. Cash, credit and part-paid sales all use the same validator. |
| get_transaction_history / get_repayment_history / get_expense_history | `get_transaction_history(kind)` |
| prepare_repayment | `assistant_prepare_operation(kind: repayment)`. Always allocated to **one** sale; asks which sale when there are several. |
| prepare_expense | `assistant_prepare_operation(kind: expense)` |
| get_daily_summary / get_weekly_summary | `get_business_financial_summary` |
| get_outstanding_debt | `get_customer_balances` (customers who owe, and the total) |

All of these run with the trader's JWT, so RLS and the in-function membership checks apply.

## Confirmation workflow (`assistant_pending_operations`, migration 6)

- **Creation:** `assistant_prepare_operation` re-uses the exact validators that `record_*` use, so the card shows what will actually be saved. It stores server-normalised `params`, the DB-computed `preview`, a 15-minute `expires_at` and its own `idempotency_key`.
- **Tamper-proof:** clients have SELECT only. A trigger blocks every change to an operation's content, even by privileged roles. Status can leave `pending` only once.
- **Confirm** takes only the `operation_id`. Any amounts or other details sent by the client are ignored.
  - It checks the owner, membership, status and expiry, then calls `record_*`, which re-validates everything.
  - A balance that changed since preparation is rejected.
  - Confirming twice returns the first result.
  - A failed or interrupted confirm leaves the card pending, and retrying it cannot double-record.
- **Housekeeping:**
  - Preparing a new card cancels older pending cards in the same conversation.
  - Typing "cancel" cancels the latest card.
  - Expired cards are refused.
- **Audit:** every prepare, confirm and cancel is written to `agent_activity`.

## Conversation and context

- Messages are stored in `assistant_conversations` and `assistant_messages`.
  - Traders' messages are inserted with the user's JWT.
  - Muyiwa's replies are inserted by the Edge Function with the service key, because clients may not write assistant messages. This happens only after the conversation's ownership is verified, and it is the only use of that key.
- The open request (the **draft**: intent, extraction, resolved customer or sale, and what Muyiwa is waiting for) is stored on the clarification message. The next turn merges into it, so "20k" after "How much did she pay?" completes the pending sale.
- Only the last 8 turns (each cut to 300 characters) plus the draft go to the model. Balances are always re-queried, never taken from chat history.
- The Assistant page reloads the latest conversation from the database, along with each card's live status, so interrupted sessions resume correctly.

## Security controls

- Gemini gets no database access or credentials, and never sees SQL.
- The business always comes from the trader's membership, not the request or the model.
- Model output is untrusted and validated. Unknown keys are dropped, and only allow-listed RPCs are reachable.
- Prompt injection:
  - the trader's text is delimited and labelled as data;
  - the system prompt maps rule-breaking requests to `unsupported`;
  - and even a model that "obeys" can only read the trader's own business through RLS-protected functions.
- Financial writes always need an explicit confirmation of a prepared card: tapping Confirm, or a separate typed or spoken turn that passes the strict confirmation check (see "Voice"). The model's "confirm" label alone never confirms.
- `GEMINI_API_KEY` and the service key exist only in Edge Function secrets. A build scan found neither in the browser bundle.
- Logs contain metrics only (intent, outcome, latency, tokens, error class), never message text, names or amounts.
- Limits: 15 messages per minute per user (typed and spoken turns combined), 30 pending operations per 10 minutes per user, 1,000 characters per message, 8 KB per JSON request, and for voice 1.5 MB / 60 s per recording.

## Tests and results

| Suite | Runs against | Result here |
| --- | --- | --- |
| `supabase/tests/database/03_assistant_operations.test.sql` (pgTAP) | Real PostgreSQL 16 | **52/52 pass**. Covers prepare, confirm, cancel, single use, expiry, tampering, re-validation, cross-user access and anon access. |
| `01` + `02` (Phases 2–3, after the record_* refactor) | Real PostgreSQL 16 | **210/210 pass** |
| `tests/muyiwa/unit.test.ts` | — | **10/10 pass**. Covers money parsing, schema rejection, name matching (tone marks, Iya/Mama), the prompt and request validation. |
| `tests/muyiwa/pipeline.test.ts` | Real PostgreSQL 16 plus a scripted model | **26/26 pass**. Each language case's expected extraction runs through the real engine and database. |
| `tests/muyiwa/workflow.test.ts` | Real PostgreSQL 16 plus a scripted model | **26/26 pass**. Covers multi-turn flows, confirm, duplicates, cancel, expiry, failed or interrupted confirms, security, prompt injection, Gemini timeout, 429, unavailable or missing key, malformed and unknown output, amount mismatch, database failure, rate limit and history window. |

Mutation checks: making the code auto-pick an ambiguous customer failed 3 tests, and trusting the model's amount over the trader's digits failed 2.

### Language accuracy: not yet measured against real Gemini
Gemini's API is not reachable from the build environment, so **the model's own understanding of English, Pidgin and Yoruba has not been tested**. The pipeline tests prove that MTA handles a *correct* extraction properly in each language. To measure the model itself, run:

```bash
GEMINI_API_KEY=… npm run eval:muyiwa      # 26 cases: 9 English, 6 Pidgin, 9 Yoruba, 2 mixed
```

Add real traders' phrasings to `tests/muyiwa/fixtures.ts` as you collect them.

**Yoruba note:** the spec example "egberun lona marundinlogorin … egberun marundinlogbon" literally means ₦75,000 and ₦25,000 in standard counting, not ₦85,000 and ₦50,000 ("marundinlogorin" is 80 − 5; "marundinlogbon" is 30 − 5). The fixtures use "egberun marundinlaadorun" (₦85,000) and "egberun lona aadota" (₦50,000). Pidgin and Yoruba reply templates (`i18n.ts`) and fixtures should be reviewed by native speakers.

## Voice (voice-first milestone)

Speaking is the main way to use Muyiwa; typing still works the same way.

### One completed utterance = one request (one model call with routing off)

> With `SPEECH_ROUTING=on`, a turn makes one or two Gemini calls and at most one NaijaLLM call. See [SPEECH_ROUTING.md](SPEECH_ROUTING.md). With routing off (the default), everything in this section holds as written.
```
Browser (any page)                         Edge Function                        Gemini
 mic → MediaRecorder + Web Audio VAD
 (nothing is sent while recording)
 end of speech (1.9 s silence) or Finish
 final chunk → one Blob + client_turn_id ─▶ auth → membership → validate audio
                                            claim turn (idempotency)
                                            load history / open question / pending card
                                            ONE generateContent(audio + context) ──▶ transcript + intent + fields (JSON)
                                            validate → transcript becomes the user's message
                                            deterministic confirm/cancel/choice checks
                                            planner (same as typed) → reply, card, navigation
 router.push(allow-listed path) / card ◀── response; turn marked completed
```

- **Capture** (`src/lib/voice/session.ts`, `vad.ts`): `getUserMedia` with echo cancellation, noise suppression and auto gain; `MediaRecorder` with a format chosen by `isTypeSupported` (webm/opus, ogg/opus, mp4, aac); a 50 ms level meter feeding a local VAD. The VAD calibrates the room's noise floor, needs 300 ms of voiced sound within a 1 s window before it believes anyone is speaking (clicks and steady noise don't count; gaps between syllables don't reset it), then ends the turn after 1.9 s of silence. It never auto-finishes in the first second, stops on its own after 60 s, and gives up without sending anything after 15 s with no speech. Finish and Cancel are always visible.
- **States:** `idle → requesting_permission → recording → finalizing → processing → success | error`. Start is ignored while busy, so sessions can't overlap; Finish is idempotent. Microphone tracks and the AudioContext are released on finish, cancel, error and unmount.
- **Submission:** only after the recorder's final `dataavailable` and `stop`. Recordings with no detected speech are never sent. The turn id is created once per recording and reused for retries.
- **App-wide:** `MuyiwaProvider` and `VoiceDock` sit in the app shell, so the microphone is on every page (Muyiwa, Records, Customers & Stock, Summary, customer pages) and a recording survives navigation. On the chat page the mic sits in the composer and results appear in the conversation; elsewhere a small panel shows what was heard, Muyiwa's reply and any card.
- **Transport:** `multipart/form-data` (`action=voice`, `conversation_id`, `client_turn_id`, `duration_ms`, `audio`). The server checks the session before reading the body, caps the body while reading it, allows only webm/ogg/mp4/aac, checks the file's magic bytes match its declared type, and refuses recordings under 0.3 s, over 61 s or over 1.5 MB. Audio is held in memory for the one model call and never stored.
- **Model call** (`gemini.ts`): the audio goes inline in the same `generateContent` request as the instructions, history, open question and pending card, with `VOICE_JSON_SCHEMA` (transcript and `audio_status` first, then the normal extraction fields). Voice turns are **never retried automatically**: a timeout, 429, outage or malformed output returns a `failure` and the browser keeps the recording for an explicit Retry. (Typed messages keep Phase 4's single retry on malformed output.) Audio costs about 32 tokens a second, so a 10 s command is about 320 tokens before context.
- **Persistence:** nothing is written until the model has produced a transcript. The transcript then becomes the user's message and the normal planner runs. A failed voice turn stores no message.
- **Idempotency** (migration 7, `assistant_turns`): one row per `(user, client_turn_id)`, storing only status, attempt count, conversation and the ids of the messages created — no audio, transcript, names or amounts. A duplicate of a completed turn replays the stored messages without calling the model or preparing anything; a duplicate in flight gets 409; a failed turn can be retried with the same id (up to 10 attempts). A retry after a lost response finds the conversation the first attempt created.

### Navigation
Intent `navigate` with a `destination` from a fixed list: `assistant`, `records`, `sales_records`, `expense_records`, `repayment_records`, `customers`, `summary`, `customer`. The server maps it to a path (`navigation.ts`); the model never supplies a URL, and the browser checks the path against the same allow-list before calling `router.push`. A customer page is opened only after the name resolves to one of the trader's own customers; similar names get a choice question first.

### Spoken confirmation
- Only the proposal in Muyiwa's **last** message can be confirmed by speech, and only in a **separate** turn — a request never confirms itself ("…save it" in the same breath just prepares the card).
- The words must pass `isExplicitConfirmation` (`confirmation.ts`): the whole utterance is an explicit yes/save phrase in English, Pidgin or Yoruba ("yes, save it", "yes o, make you save am", "bẹ́ẹ̀ni, fi pamọ́"). Anything conditional or extra ("okay", "maybe", "yes but make it 40k") gets "I haven't saved it — say 'yes, save it' or tap Confirm". The model's own `confirm` label is never enough.
- Confirmation then goes through `assistant_confirm_operation` exactly as the button does (single use, expiry, re-validation, idempotency). "Cancel that" uses `assistant_cancel_operation`.
- Proposal replies now include a one-sentence spoken summary built from the database preview ("This sale to Mama Tunde totals ₦150,000; ₦100,000 paid now and ₦50,000 on credit.") so the trader can confirm by ear.

### Voice results
| Suite | Result |
| --- | --- |
| `tests/voice/session.test.ts` — capture lifecycle with fake browser APIs: permission granted/denied, no mic, unsupported recorder or format, silence detection, pauses, syllabic speech, noise and clicks, manual Finish, double Finish, Cancel (also during the permission prompt), empty audio, 60 s cap, 15 s no-speech, network error keeps the recording and turn id, resources released | **20/20 pass** |
| `tests/muyiwa/voice.test.ts` — real PostgreSQL + scripted model: request validation (MIME, magic bytes, size, duration, ids), one call per turn, transcript stored, duplicate replay, double-tap 409, timeout/429/outage/malformed/missing key/no speech with no silent retry and nothing stored, explicit retry, lost response on a new chat, rate limit, voice continuation, spoken confirm in 3 languages, unclear affirmatives, self-confirm prevention, voice cancel, navigation (fixed, customer, ambiguous, other business), authorization, and 17 command cases through the pipeline | **65/65 pass** |
| `supabase/tests/database/04_assistant_turns.test.sql` | **29/29 pass** |
| Real Chrome (fake microphone fed a speech-like WAV) | One submission 1.8 s after the last syllable; a 1 s pause did not end the turn; valid 26 KB WebM; Retry reused the turn id; silence sent nothing; denied permission reported; tracks released; no network request during recording. In the whole app: mic on every page, recording continued across a Records → Summary navigation. |

Mutation checks: trusting the model's `confirm` label failed 2 tests; a silent retry on provider failure failed 5; ignoring the idempotency claim failed 2.

### Voice limitations
- **Not run against live Gemini audio.** The audio request shape follows the SDK types and Google's docs, but no real recording has been sent to Gemini from here. Transcription quality in Pidgin and Yoruba is unmeasured: use `npm run eval:muyiwa -- --audio samples/manifest.json` with real recordings (see `samples/README.md`).
- Safari records `audio/mp4`; it is sent as `audio/m4a`, which Google lists, but this hasn't been tested on an iPhone.
- The 60 s limit is enforced in the browser and by the duration field and byte cap on the server; the server does not decode the audio to measure its length.
- The VAD is energy-based. Loud, speech-like background (a radio, nearby conversation) can keep a turn open until Finish or the 60 s cap.
- `assistant_turns` rows are kept indefinitely (no cleanup job yet).

## Voice replies and live progress (Phase 5)

### Live task progress
- A task is a turn (typed message, spoken turn, or Confirm/Cancel tap). Its progress is stored on `assistant_turns` (migration 9) and pushed to the owner over a **private** Realtime topic `muyiwa:<user id>`.
- **Events come only from real backend steps.** `progress.ts` is called next to the actual work: `interpreting` just before the Gemini call, `understood` after a valid result, `resolving_entities` before and after the customer lookup, `retrieving_data` before each read RPC, `preparing_action` before `assistant_prepare_operation`, `executing_action` before `assistant_confirm_operation` / `assistant_cancel_operation`. Gemini never writes progress text.
- **Final stage from the result.** `completed:saved` only when the database returned a confirmed write. Expired, refused or failed saves end as `failed`. A cancelled card ends as `cancelled`, and a proposal ends as `awaiting_confirmation`.
- Events are codes; the browser maps them to fixed wording in English, Pidgin and Yoruba (`src/lib/muyiwa/tasks.ts`). No names or amounts travel in progress events.
- Writes are queued so they don't slow the turn. Identical consecutive events are skipped, and a failed progress write never fails the turn. Each progress event is one small RPC: 3–7 per turn.
- **In the app:** one bubble updates in place ("Finding the customer… → Customer found → Preparing the sale"). When the reply arrives, it collapses into a "N steps" disclosure under the reply. If live updates aren't connected, the bubble says only "Sending…" (it never guesses).
- **Reconnects and navigation:** the provider lives in the app shell, so navigation doesn't interrupt anything. On every (re)subscribe it reads the latest turns from the database. A task that finished while the page was away reloads the conversation.
- **One task at a time** per user, enforced in the database (`turn_busy` → 409) and in the UI.

### Spoken replies (text-to-speech)
- **Separate from understanding.** The browser asks for `{ action: "speak", message_id }`. The function loads that stored assistant reply through RLS (only the caller's own conversations) and synthesizes it. It never calls the understanding model and cannot speak arbitrary text. The one-inference-per-voice-turn contract is unchanged, and TTS requests are logged separately (`evt: muyiwa_tts`: chars, ms, bytes, outcome).
- **What is said** is deterministic (`speech.ts`). It uses the reply's `speech` field when the text alone would be incomplete. For example, a summary card gets "Today you sold ₦250,000 from 6 sales…", and a confirmation question ends with "Should I save it? Say “yes, save it”, or say cancel." Otherwise it uses the reply text. References (`S-000123`), markdown and symbols are removed. ₦ amounts become words ("one hundred and twenty-five thousand naira and fifty kobo"). Yoruba keeps digits, because I don't generate Yoruba numerals.
- **Provider.** `SpeechProvider` is a small interface; `GeminiSpeechProvider` (`gemini-tts.ts`) uses `gemini-3.8-flash-lite-tts` through `generateContent`: `speechMetadata.style` for delivery (inline directions would be read aloud), a prebuilt voice (`Achird`, listed as *Friendly*; change it with `GEMINI_TTS_VOICE`), WAV output (raw PCM from older TTS models is wrapped). Muyiwa's style: warm, calm, confident, natural pace, a natural Nigerian English accent, not theatrical.
- **Languages are opt-in.** `TTS_LANGUAGES` (default `en`) AND the provider's own list must both include the reply's language, or nothing is synthesized and the app shows a short note under the reply. Google's 3.8 TTS language list includes English and Hausa but **not Yoruba or Nigerian Pidgin**. The Gemini provider therefore declares `en` and `pcm` (Pidgin is English-based and may be intelligible; enable `pcm` only after native speakers approve `npm run tts:muyiwa` clips), and never `yo`. Replies are never translated to make them speakable.
- **In the app.** In *auto* mode (the default), replies are spoken after a spoken turn and for the rest of that conversation (so "Saved" is heard after a Confirm tap). Typed-only conversations stay silent. The header button switches between *when I speak*, *always* and *off*, saved on the device. Every reply has Play/Stop.
- **Playback rules** (`src/lib/voice/speaker.ts`):
  - There is one audio element, so audio never overlaps.
  - Each reply plays automatically at most once.
  - Tapping the mic, sending, Confirm/Cancel, a new chat or a "stop" command silences Muyiwa immediately.
  - Audio still loading when that happens is discarded.
  - Priority: a saved result (1) interrupts; a confirmation question (2) waits for a result but beats ordinary replies (3).
  - If the browser blocks autoplay, the reply shows **Tap to hear** and is never retried silently.
  - Audio is cached per reply and pace (12 clips), so Replay doesn't call the API again.
- **A saved result is spoken only after the server returned it**, which happens only after the database confirmed the write. A failed or blocked voice reply never changes a record; the text is always on screen.
- **Voice commands** (`voice-commands.ts`, strict whole-utterance matching, checked before anything else):
  - "stop" / "be quiet" / "dákẹ́" → stop talking. This **does not cancel** a pending card; "cancel" still cancels it.
  - "repeat that" → replay the last spoken reply.
  - "speak slower" → slower pace, then replay.
  - "don't speak" / "text only" → voice replies off.
  - "speak to me" → on.

  Typed commands make no model call. A spoken command still costs its one understanding call.
- **Not done (deliberately):** spoken milestone announcements ("I'm saving your sale"). They would arrive after the save, which usually takes a fraction of a second, so progress is shown visually and only the result is spoken. Server-side audio caching is also not done.

### Phase 5 results (in this environment)
| Check | Result |
| --- | --- |
| `tests/muyiwa/progress.test.ts` (real Postgres): stage sequences for sale/confirm/summary/navigation/model failure/cancel/decision taps, refused save → failed, progress outage tolerated, one task at a time, voice commands, speak endpoint (RLS, language gating, failures), speech text | 25/25 pass |
| `supabase/tests/database/06_task_progress.test.sql` | 47/47 pass |
| `tests/voice/speaker.test.ts`: controller (modes, once-only, stale/stop, priority, commands, persistence, autoplay block, unsupported language) and progress view (ordering, dedupe, labels) | 15/15 pass |
| Real Chrome (headless): a WAV made by `pcmToWav` played through the controller: play → end → interrupt by a saved result → stop; progress bubble and step list rendered with the app's CSS | pass |
| Live Gemini TTS, Supabase Realtime delivery, phones | **not run here** (no network access to Google; no live Supabase). Run `npm run tts:muyiwa` and test the deployed app. |

## Setup

1. **Migrations.** Apply migrations 6–9 with `npm run db:push`, which is guarded to the MTA-Hackathon project.
2. **Secrets.** Run these with your project linked:
   ```bash
   npx supabase secrets set GEMINI_API_KEY=<key from Google AI Studio>
   npx supabase secrets set ALLOWED_ORIGIN=https://<your-app-domain>     # recommended
   npx supabase secrets set GEMINI_MODEL=gemini-3.8-flash                # optional
   npx supabase secrets set GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts   # optional (default)
   npx supabase secrets set GEMINI_TTS_VOICE=Achird                      # optional (default)
   npx supabase secrets set TTS_LANGUAGES=en                             # optional (default): languages Muyiwa may speak
   ```
3. **Deploy.** Run `npx supabase functions deploy muyiwa`. JWT verification stays on (the default).
4. **Test.** Open Muyiwa in the app, send "I sold rice for 20k cash", check the card, then tap Confirm. The sale should appear in Records. Then tap the microphone, say "I spent 5k on transport", wait for the card, and say "yes, save it".

## Known limitations
- Live Gemini accuracy is unmeasured (see above), and the Pidgin and Yoruba templates are unreviewed.
- **One business per user:** Muyiwa acts for the user's first business membership.
- Sales from chat aren't linked to product records (free-text items), and stock is not deducted.
- **Reversals and edits** still happen in Records, not in chat.
- Voice: see the limitations in "Voice" below.
