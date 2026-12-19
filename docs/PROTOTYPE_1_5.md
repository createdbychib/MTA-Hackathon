# MTA Prototype 1.5 — handoff

Date: 2026-12-18. Extension of Prototype 1.3/1.4 (migrations 12–16). Typechecked, linted, built (`next build`), and tested against **local PostgreSQL 16** and a **local stand-in for Supabase** (not Supabase, not Gemini). **Nothing here has been run against real Supabase, Gemini, Groq, OpenRouter, a real microphone, or a phone.** Migration 17 is a local file; I did not apply it anywhere remote.

## 1. Persistence — root cause and fix
**Root cause.** Every write intent was hard-wired to stop at a proposal card that needed a button tap or an exact confirm phrase, and "what is pending" was read only from Muyiwa's *last* message. So a spoken "record it" produced a card, and "Save this" after any other reply answered "nothing to confirm". Nothing about the database was broken; the app simply never asked it to write.

**Fix.** After the planner prepares a priced operation, `autoSave()` (engine.ts) calls the **same** `assistant_confirm_operation` the Save button calls — idempotent, single-use, DB-priced — when the trader's words authorised it (`autosave.ts`). It does **not** auto-save when: the message is a question, a hedge or a "draft/don't save yet"; the card carries notes; a new customer would be created; the amount is over ₦1,000,000; audio was unclear; the request was aborted; the card was amended; or the trader switched "Always ask me" on (Settings). If the confirm call fails, the proposal stays with a visible **Save failed** note and the Save button; nothing is reported saved. Explicit "save/cancel" now finds the pending operation by **database lookup**, not by the last message. A correction after a save never edits the record: Muyiwa says so and points to Undo/Records. Sending a message or reminder is **never** auto-performed.

UI states: card (Draft) → "Saved to your records — confirmed by the database" chip, or "Save failed — nothing was recorded" chip. The soft "saved" sound plays only on that confirmed state.

## 2. Context and memory
- Active conversation + stored history (unchanged) — now filtered by `mode`; History page (`/history`) lists conversations via `list_conversations` (counts of *confirmed* saved records per conversation, kept apart from what was said). Tap one to reopen it.
- Business memory: ledger/customers/stock read from the database each turn (never from chat text).
- Memory notes (`assistant_memories`, own-row RLS): "Remember that …" / "What did I tell you about X" / "what did we discuss before" — rule-parsed, in English/Pidgin/Yoruba. Notes are not ledger data.
- Preferences: auto-save, business context (≤400 chars), interaction mode, interpreter direction, cue settings. Mode/cue/direction prefs are **device-level** (browser storage, non-sensitive, never grant access). `auto_save` and `business_context` are stored in the account row (migration 17).

## 3. English ⇄ Yoruba
Language routing is unchanged (utterance language vs reply language kept separate; names such as Juwon are preserved). New **Interpreter** (`/interpreter`): choose Auto / English→Yoruba / Yoruba→English, tap "English speaks" or "Yoruba speaks", or type. Shows original, detected/selected direction, translation, confidence note, **Play** (existing speech route), **Device voice** fallback, **Fix** (retype what was said → re-translate, replaces the earlier one), **Sale draft** (hands the English wording to Muyiwa as "draft only"). Turn-based request/response — **not** live streaming. Touches no ledger table (tested). Backend: Gemini → (voice) Groq Whisper with language hint → text translation via the provider chain; validator refuses malformed output. Yoruba speech output needs `TTS_PROVIDERS=gemini,naijallm` and `TTS_LANGUAGES` including `yo`; Gemini TTS itself has no Yoruba, so without NaijaLLM TTS the Play button reports unavailable and Device voice / reading is the fallback.

## 4. Agent behaviour, compact UI, dashboard
- New chained analysis `day_review`: "how did yesterday go, who owes me most, will my rice last?" → three read-only steps (overview, customers, inventory) → one answer built from database facts (no model wording). Needs migration 17 (the `agent_tasks.kind` check).
- Existing controls kept: stop/pause/resume/redirect/queue, genuine progress states.
- **Live Agent is no longer full-screen.** It is a bottom panel above the nav (max ~half the screen) with a minimise pill; the page behind stays visible; minimising keeps the task running.
- **Mobile web-app shell.** App root is `position: fixed`; only `<main>` scrolls. Floating pill bottom bar (Home, Muyiwa, Records, Customers, Summary) + round **⋯** button: **Voice ⇄ Text** switch (Text removes the mic and Live), Interpreter, Conversations, Analytics, Settings. Verified in a 390×844 emulated browser: bar position unchanged after scrolling, document never scrolls.
- **Home** (`/home`, now the landing page): yesterday's sales / count / cash vs credit / collected / still owed; 7-day chart; stock outlook (days left = stock ÷ 30-day average sales; shows "not enough sales yet" instead of a guess); calculated insights; quick asks. Refreshes after a save.
- **Sound cues** (`src/lib/audio/cues.ts`): three soft, click-free tones (ready / saved / problem), peak ≈ ⅓ full scale, volume + mute + vibration in Settings, never played while Muyiwa is speaking, no sound for old messages on reload. Replaces the old beep.

## 5. New migration, rollback, order
`supabase/migrations/20261219001000_memory_history_interpreter.sql` — `assistant_conversations.mode`; `user_preferences` columns; `assistant_memories`; `list_conversations()`; `agent_tasks.kind` + `day_review`. Rollback: `supabase/rollbacks/20261219001000_memory_history_interpreter.down.sql` (irreversible for stored notes and new pref values; deletes `day_review` analysis tasks, which are read-only). Apply → rollback → re-apply proven on a scratch local DB (`scripts/db/test-rollback-17.sh`).

**Deployment order (you run these, in your MTA-Hackathon project only):** migrations 12, 13, 14, 15, 16, **17** in that order (you said 11 is applied) → deploy the Edge Function from `muyiwa-function-bundle-1.5.zip` → deploy the frontend. Deploy the function *before* the frontend, and the migration *before* the function (the function tolerates a missing `mode`/`auto_save` column, but `day_review` and History need migration 17). Optional env for Yoruba speech: `TTS_PROVIDERS`, `TTS_LANGUAGES` (include `yo`), NaijaLLM key.

## 6. Status of each feature
| Feature | Implemented | Run against local PostgreSQL | Run in browser (stand-in stack) | Real services / device |
|---|---|---|---|---|
| Save-on-instruction, DB-lookup confirm, failed-save handling | yes | yes (10 tests) | not driven through the UI | no |
| Memory notes, history digest, `list_conversations`, RLS | yes | yes (+13 pgTAP) | History page renders | no |
| Interpreter backend (validate, store, no ledger writes) | yes | yes (scripted provider) | page renders only | **no Gemini/Whisper call made; Yoruba quality unknown** |
| Interpreter recording UI | yes | — | **not exercised (no mic)** | no |
| `day_review` chained analysis | yes | yes | — | model routing to it untested with real Gemini |
| Compact Live panel, ⋯ menu, fixed bar, Text mode | yes | — | yes (10 checks, 390×844) | **no real phone** |
| Home dashboard | yes | data functions tested | renders with seeded stand-in data | — |
| Sound cues | yes | waveform unit-tested | — | **never heard on a device; volume unverified** |
| Haptics | yes | — | — | untested |
| Yoruba text-to-speech | interface only | — | — | **not configured / not tested** |
| Settings (auto-save, cues, mode, context) | yes | — | page renders | — |

Test counts: muyiwa 313/313, voice 116/116, analytics 35/35, agent-ui 13/13, unit 8/8, pgTAP all 13 files pass, `tsc` (app + functions) and `eslint` clean, `next build` succeeds, browser shell script 10/10.

## 7. Synthetic demo data and the two-minute script
`supabase/demo/seed_demo_juwon.sql` — edit the email at the top, run in the SQL editor of your **demo** business. It acts as you and calls the real `record_sale/record_expense`, so balances and stock move exactly as in the app. Idempotent (re-run changes nothing — checked), refuses a business that already has real activity. Result: Mama Tunde owes ₦43,500, **Juwon ₦32,000**, Bisi ₦4,000; sales yesterday and last week; rice at 3 bags (low).

1. Open **Home**: yesterday's numbers, week chart, rice flagged low.
2. "Who owes me money?" → Mama Tunde first, Juwon second.
3. "Show me Juwon's last order."
4. "He just paid five thousand naira. Record it." → saved straight away (✓ chip, soft tone, Home updates). Do this once.
5. "How much does he still owe?" → ₦27,000.
6. "How did yesterday go, who owes me most, and will my rice last?" → mid-answer say **Stop**, or type "use last week instead" to redirect.
7. **⋯ → Interpreter**: tap English, say "How much is one bag of rice?" → Yoruba; tap Yoruba, answer in Yoruba → English.
8. Back to **Home**: owed amount has dropped by ₦5,000.

## 8. Limits that affect a live demo
- Nothing was run with a real Gemini key: extraction quality of "He just paid five thousand naira" (resolving "he" to Juwon from context), `day_review` routing and Yoruba translation are **unproven**. Rehearse steps 3–7 once on the real stack.
- An auto-saved record cannot be edited in place; "change it to 6,000" gets an explanation and a pointer to Undo/Records.
- New-customer sales and amounts over ₦1,000,000 still show a card first.
- Interpreter is turn-based. Yoruba voice output depends on NaijaLLM TTS; otherwise read from screen or use Device voice (Yoruba voice on phones is often missing).
- `interaction_mode`/cues are per-browser; they don't follow the trader to another device.
- The compact panel is checked in an emulated browser only. Real iOS Safari address-bar behaviour is untested.
- Paid-provider budget rules from 1.3H are unchanged; the interpreter uses the same router and budget guard.
