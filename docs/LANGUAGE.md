# Language: conversation, utterance and names are separate

Three different questions, answered separately:

| Dimension | Meaning | Decided by | Can it change the reply language? |
|---|---|---|---|
| **Conversation language** | The language Muyiwa replies in | `language-state.ts` (deterministic) | It is the reply language |
| **Utterance language** | What one message was spoken or typed in | Gemini `language` (validated enum) and the `speech` block when routing | Only if `LANGUAGE_AUTO_SWITCH=on`, the message is clear, and it has ≥ 5 words once names are removed |
| **Entity language** | Where a name comes from (Juwon, Chinedu, Aisha) | Nobody | **Never**: names are removed before any evidence is counted |

## Root cause of the bug

Muyiwa used to take the reply language from Gemini's `language` for **each message**, in `engine.ts`'s `planFromExtraction`. Nothing stored a conversation language. Gemini's prompt didn't say to ignore names, so a message like "Juwon bought rice", labelled `yo`, was answered in Yoruba.

## Rules (`resolveLanguage`)

1. **Established language.** This is the language of the last reply in this conversation. In a new chat, it's the language of the trader's most recent reply in any conversation. That carries their preference across chats and resumed sessions, with no new table.
2. **Explicit request.** For example "speak Yoruba from now on", "abeg talk Pidgin", "reply in English" or "ẹ sọ Yorùbá". This switches the language, and is acknowledged in the new language without a model call.
3. **First message ever.** It sets the language only if it's clearly in one language and has at least 3 words once names, numbers and amounts are removed. Otherwise the language is English.
4. **Otherwise the established language is kept.** Auto-switching is off by default; turn it on with `LANGUAGE_AUTO_SWITCH=on`.
5. **Igbo or Hausa requested.** No reply templates exist yet for these languages. Muyiwa says so honestly in the current language and changes nothing. Igbo and Hausa are still *understood*, through speech routing and Gemini.

Each reply stores `language` (the response language, which TTS uses) and `language_state: { utterance, switched, unsupported_request? }`. The chat header shows "Replying in …" using the backend's value; the frontend never infers a language itself.

**Speech routing is separate.** The routing variety decides which recogniser hears the audio (Gemini or NaijaLLM). It never decides the reply language.

## Names

- **Never translated or "corrected" silently.** The planner resolves names against the trader's customers. Cards, replies and TTS use the registered spelling, which comes from the database.
- **Suggestions, not substitutions.** A name the recogniser misheard ("June" for Juwon) or split ("Ju won") is offered as a choice through sound-alike matching.
- **The transcript keeps what was heard.** It's the trader's own words.
- **Not built yet: confirmed aliases.** Remembering that "June" means Juwon after the trader picks it once would need a `customer_aliases` table. Until then, each mishearing asks again.

## TTS

- TTS speaks the stored response language. A Yoruba name never selects a Yoruba voice.
- `TTS_PROVIDERS=gemini,naijallm` (optional) adds NaijaLLM as a fallback voice, and as the only Yoruba voice. To enable Yoruba speech, also set `TTS_LANGUAGES=en,yo`.
- Pidgin is spoken only by Gemini, and only when `pcm` is in `TTS_LANGUAGES`.
