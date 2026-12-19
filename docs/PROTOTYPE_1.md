# MTA Prototype 1: identity, Live Agent, languages, adaptive listening

## Design direction

**One assistant you can watch working.** The reference character is kept, as approved, but turned into a *system* rather than a picture:
- **Silhouette.** He's cut out so his cap rises above the disc. That shape stays recognisable at 28 px (nav pill), 44 px (header) and 176 px (Live).
- **One colour language.** Every state means one thing:
  - green: listening or speaking;
  - gold: thinking;
  - blue: working with your records;
  - steady amber: waiting for you;
  - red: failed.
  The status ring sits *behind* the cap, so the character always reads as in front of his own status.
- **The signature waveform tells the truth.** It draws only real audio:
  - microphone frequency bands while you speak;
  - the decoded loudness of his actual reply while he speaks;
  - otherwise, a still dotted line.
  No random bars, and no percentages.
- **Apple's guidance, applied:** animations use only transform and opacity, idle never animates, the welcome greetings crossfade slowly enough to read, Live opens like a modal ("dim to focus") with a visible mic indicator, Continue sits on a translucent bottom bar, and reduced motion gets opacity-only or static equivalents.
- **Not copied from the reference mockup:**
  - its analytics numbers, which weren't real data;
  - its permanent glow rings;
  - its percentage progress bar;
  - the "Thinking/Working" states shown as separate avatars, which here are one identity whose ring changes.

## Status

| Area | Status | Notes |
|---|---|---|
| Identity component and 14 states | **Implemented** | Rendered and measured in headless Chrome. Portrait source is about 193 px, cut from the reference; replace with the high-resolution original when available. |
| Real audio waveform: listening | **Implemented, browser-tested** | Chrome with a fake microphone: canvas pixels change with the audio. |
| Real audio waveform: speaking | **Implemented, partly tested** | The decode path was verified in Chrome. It can't be tested end to end without live TTS. |
| Customisable assistant name | **Implemented** | UI, nav and replies all use it; engines, tools, languages and permissions are untouched. Tested. |
| Welcome screen (5 greetings) | **Implemented, browser-tested** | Cycle order, choice, cookie, `<html lang>`, device id and cleared storage were all checked. |
| Interface translations | **Partial** | Assistant, voice, Live, navigation, settings, welcome and activity labels are translated. Records, Customers & Stock, Summary, auth pages and the language panel are still English. Igbo and Hausa are partial and fall back to English. All non-English text needs native review. |
| Preferences (device + account) | **Implemented** | Migration 10 `user_preferences`, own-row RLS, 21 pgTAP tests. Scenarios A, C and E were browser-tested; B and D need a live login. |
| 4 separate language settings | **Implemented** | App language, reply language (for new chats, or applied now), speech recognition (automatic; server-routed), spoken replies. |
| Live Agent mode | **Experimental** | It listens, detects end of speech, sends, speaks and listens again. There's no barge-in (tap to interrupt instead), and the mic is re-opened each turn (brief indicator flicker). Pauses when the app is hidden. |
| Local greetings / small talk | **Implemented** | Live greeting is local. Typed hello, thanks, "are you there" and "what can you do" are answered with no model call. Spoken ones still need speech recognition. |
| Adaptive endpointing | **Implemented (statistical)** | Learns from pauses inside your own sentences: needs 5 samples, moves at most 250 ms per step, stays within 1.2–3.5 s, has a manual offset and a reset, and the settings show what it learned. Its effect on real users isn't measured yet. |
| Pause / queue / cancel of backend tasks | **Not implemented** | Each save is one atomic RPC, so there's nothing safe to pause; Stop interrupts speech only. A queue is still to do. |
| Agentic analytics and forecasts | **Not implemented** | Deferred deliberately until the agent works reliably live. |

## Live Agent loop (`MuyiwaProvider`)

The mic re-opens only when nothing is in flight and Muyiwa isn't speaking or fetching speech:
- 25 s of silence: listen again;
- any other error: stop and show it;
- app hidden: pause;
- Pause: release the mic;
- End: leave the mode.

Audio stays on the device until the voice detector ends a sentence. Then that one recording goes through the normal speech router.

## Adaptive endpointing (`src/lib/voice/adaptive.ts`)

`wait = clamp(EWMA(longest pause per utterance) × 1.5 + 350 ms, 1.2 s, 3.5 s) + your offset`

Nothing changes before 5 utterances have been measured. It's stored in your preferences as `vad_profile`, with bounded numbers checked by the database. The only input is pause lengths; no audio is uploaded or stored.
