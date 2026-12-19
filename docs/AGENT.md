# Muyiwa's agent lifecycle and presence

## One source of truth
`src/lib/muyiwa/agent.ts` → `deriveAgent()` produces the single `AgentSnapshot` the interface reads (`useMuyiwa().agent`). It is **derived, never stored**, from what already tracks reality:

| Source | Gives |
|---|---|
| Voice session (`lib/voice/session.ts`) | listening (real mic level), finalizing, recording errors |
| In-flight request + backend progress events (Realtime / `assistant_turns`) | understanding → planning → retrieving_context → executing → completed / failed |
| Proposal card status, in-flight Confirm/Cancel | awaiting_confirmation, executing |
| Voice output (`lib/voice/speaker.ts`) | responding (fetching audio), speaking |
| Last outcome (2.5 s) | completed / failed, then idle |

Because nothing is stored, the orb can't say "working" after the backend has finished or failed.

**States produced:** `interrupted` (playback stopped by you), `idle`, `listening`, `finalizing_input`, `understanding`, `planning`, `retrieving_context`, `working` (unknown backend stage), `awaiting_confirmation`, `executing`, `responding`, `speaking`, `completed`, `failed`.

Three states from the spec are deliberately not produced:
- **`verifying`:** the save RPC verifies and returns in one step, and no separate event exists.
- **`interrupted`:** stopping playback returns to whatever is true.
- **percentages:** no operation reports one, so progress is an indeterminate arc.

**Precedence** (first match wins): listening → finalizing → in-flight request (backend stage) → recording error → speaking / responding → pending card → recent outcome → text error → idle.

## Readers
- `AgentPresence` (`components/muyiwa/agent-presence.tsx` + `.mp` CSS in `globals.css`): appears in the chat header, the recording panel and the off-chat agent pill.
- `MicButton`: disabled while Muyiwa is busy, except to finish a recording. Its ring follows the real input level.
- Chat header: shows the agent's label while working, otherwise the language panel.
- Off-chat pill: shows the orb and label whenever Muyiwa isn't idle; tap it to open the chat.

## Animation rules
- Only transform and opacity animate. Idle runs no animation.
- Listening follows the real microphone level (`--lvl`).
- Work states share one indeterminate rotating arc: green for understanding, blue for retrieving and planning, dark green for executing.
- Awaiting confirmation is a still amber ring.
- Speaking shows three bars. They animate during real playback but don't follow the audio level, because using the audio element as a Web Audio source is unreliable on iOS Safari.
- Completed is one pop; failed is one shake.
- `prefers-reduced-motion`: there's no motion. Each state is shown by colour, ring and icon only.

## Languages (capability registry)
`supabase/functions/_shared/muyiwa/capabilities.ts` is shared by the backend (`REPLY_LANGUAGES` is derived from it) and the app (the language panel). Each flag shows how it's known:
- `live`: checked with the real provider;
- `unit`: tested with scripted providers;
- `none`: unavailable.

| Language | Tier | Listen | Understand | Reply | Speak |
|---|---|---|---|---|---|
| English | Primary | Gemini, NaijaLLM `en` (unit) | live | live | Gemini / NaijaLLM (unit) |
| Nigerian English | Primary | Gemini, NaijaLLM `en` (unit) | live | live | Gemini / NaijaLLM (unit) |
| Yoruba | Primary | Gemini, NaijaLLM `yo` (unit) | live | unit (needs native review) | NaijaLLM only (unit) |
| Pidgin | Beta | Gemini only | live | unit | Gemini, off until review |
| Igbo | Beta | Gemini, NaijaLLM `ig` (unit) | unit | **none** (said explicitly) | NaijaLLM (unit), unused |
| Hausa | Beta | Gemini, NaijaLLM `ha` (unit) | unit | **none** (said explicitly) | NaijaLLM (unit), unused |
| Others (French, Twi…) | Unsupported | — | — | honest refusal | — |

Choosing a language in the panel sends "Please speak X from now on" to Muyiwa. The backend stays the only place the conversation language is decided, and the conversation continues.
