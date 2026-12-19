# MTA Prototype 1.6 — floating Muyiwa, remove records, real answers

Date: 2026-12-18. Typechecked (app + function), linted, `next build` OK, tested on **local PostgreSQL 16** and a **local stand-in for Supabase** (not Supabase, not Gemini). **Nothing here has run against real Supabase, Gemini, Groq, OpenRouter, a real microphone, or a real phone.** Migration 18 is a local file; I did not apply it anywhere remote.

## What you reported → what changed
| You said | Change |
|---|---|
| Muyiwa should float like a bubble you can place anywhere | New `MuyiwaOrb` replaces the full-width Live panel and the mic dock. 60px bubble with Muyiwa's face and an audio-reactive glow (green listening/speaking, blue thinking, amber waiting for your OK, red problem). Drag it anywhere: it follows the finger 1:1, keeps momentum when you flick, snaps to the nearest edge with a spring, resists at screen edges, and can be grabbed mid-flight. Position is remembered (layout only, never access). Keyboard: Alt+arrows. Reduced-motion/transparency respected. |
| Cannot interrupt mid-recording | Tap the bubble while it is speaking or working → stops everything and listens. Tap while recording → finishes. Esc cancels. Barge-in (talk over Muyiwa) is on by default in Live mode. |
| Cannot remove a record it just created | New **void** operation (migration 18). "Remove the expense", "undo that sale", "delete the ₦700 repayment". Uses the existing owner-only `reverse_*` functions: the original row is **kept** and marked reversed (who/when/why), nothing is deleted. It is prepared as a card showing exactly which record, and saved only on your OK/clear instruction. Several matches → Muyiwa asks which (numbered). A sale that already has confirmed repayments is refused with the reason. Vague "remove that" with no kind hint or an old record never auto-removes. |
| Doesn't answer general questions / can't tell question from request | Prompt rewritten with a "question or request?" rule: questions never write; "can you remove the expense?" is a request; "I sold…" is a record; when unsure it answers or asks. General answers (reasoning, arithmetic, translation, advice) up to ~6 sentences. Live information (weather, news, sports, "who is the current…") is now **on by default** via Gemini search grounding; set `LIVE_INFO_ENABLED=false` to turn off. If the lookup fails it says so instead of guessing. General answers are labelled "General answer · not from your records". |
| Looks cool / Skydive | Panel materialises from the bubble (scale + blur), compact glass panel beside the bubble (not full screen), caption pill, page-aware suggestion chips (en/pcm/yo), task progress and cards inside the panel. The bottom bar stays fixed. |

## Migration 18 — `20261219002000_void_records.sql`
Adds `'void'` to `assistant_pending_operations.kind`, `private.validate_void_input`, and `void` branches in `assistant_prepare_operation` / `assistant_confirm_operation`. Rollback: `supabase/rollbacks/20261219002000_void_records.down.sql` (deletes pending void operations; already-reversed records stay reversed). Apply → rollback → re-apply proven on a scratch DB: `scripts/db/test-rollback-18.sh`.

**Order (you run these, MTA-Hackathon project only):** migrations 12 → 18 → deploy function from `muyiwa-function-bundle-1.6.zip` → deploy frontend. Migration before function; function before frontend. Optional: `LIVE_INFO_ENABLED`.

## Tests run
- `npm test`: unit 8, voice 116, muyiwa 319, analytics 35, agent-ui 20 — all pass; pgTAP 14 files / 688 tests PASS. New: pgTAP `14_void_records` (15), `tests/muyiwa/void.test.ts` (6, real Postgres), `tests/agent/orb-physics.test.ts` (7).
- Browser, stand-in stack, emulated iPhone 390×844 (8 checks, all pass): bubble visible above the bar; flick moved it and it snapped to the left edge; stays clear of the header; position survives reload; tap opens a compact panel (150px of 844); typed "Who owes me money?" got the DB-backed answer; bottom bar unchanged.
- Rollback 18 script passes.

## Not verified (be honest in the demo)
- No real Gemini: question-vs-request judgement and general answers depend on the live model following the new prompt; test the phrases below first.
- **Weather/news lookups unverified**: Gemini search grounding may be unavailable or rate-limited on the free tier; Muyiwa will say so.
- Drag feel only checked with a simulated mouse in Chrome; never on a real touchscreen. Real mic, barge-in against real speaker echo, and sounds not tested.
- Browser checks used synthetic text input, not voice.

## Demo script (≈90 s)
1. Home: drag the bubble somewhere, flick it to the edge — it snaps and stays.
2. Tap, say "Sold 3 noodles to Mama Tunde for 1200 cash" → saved (confirmed by DB chip).
3. "Oh, can you remove the expense?" / "remove that noodles sale" → card "Remove record" → OK → "Removed from your records" (Records page shows it as reversed, not deleted).
4. "What is the weather in Ilorin today?" → live answer with label, or an honest "couldn't look that up".
5. "Who owes me money, and will my rice last?" → chained read-only analysis.
6. Interrupt mid-answer by tapping the bubble.
