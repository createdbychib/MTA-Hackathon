# Adaptive speech routing

Muyiwa chooses a speech recogniser for each voice turn. The choice depends on the language heard, how reliable the transcript looks and the trader's own customer list. Gemini handles the speech it does well. Nigerian English, Yoruba, Igbo and Hausa, and transcripts with a suspect customer name, can be re-transcribed by **NaijaLLM** (NCAIR / N-ATLaS ASR models).

Routing is **off by default** (`SPEECH_ROUTING` unset). With routing off, the voice path is the original one: one recording, one request, one Gemini call.

## Architecture

```
 Browser                         Edge Function `muyiwa` (action=voice)
 ───────                         ─────────────────────────────────────────────────────────────────────
 record → finalize ──multipart──▶ auth → membership → validate (MIME, magic bytes, ≤60 s, ≤1.5 MB)
 (nothing streamed)               │  audio kept in memory for this turn only, never stored
                                  ▼
                          Gemini pass 1 (audio)  ─ transcript + interpretation + `speech` language ID
                                  │
                          validate language ID (closed enum; junk → "unknown")
                                  │
                          name check vs. the trader's customers (deterministic, no model call)
                                  │
                          decideRoute()  ── language registry + policy + evidence + limits
                         ┌────────┴───────────────────────────────┐
                    keep Gemini                            NaijaLLM STT (same recording,
                    (1 Gemini call)                         documented code en/yo/ig/ha, once,
                         │                                  no retry, 20 s timeout)
                         │                                         │ fail/empty/timeout ─▶ keep pass 1
                         │                                 Gemini pass 2 (text only)
                         │                                         │ fail/malformed ─▶ keep pass 1
                         │                                 reconcile the two hearings
                         │                                 (money / quantity / name rules)
                         └────────────────┬───────────────────────┘
                                          ▼
                     existing Muyiwa planner → allow-listed RPCs → confirmation card → DB
                                          ▼
                     reply (+ NaijaLLM attribution if its transcript was used) → Gemini TTS (unchanged)
```

Routing can only improve a turn. Every failure on the routed branch falls back to Gemini pass 1, which has already been validated.

## Routes

| Gemini classification | Route | Default policy | NaijaLLM code |
|---|---|---|---|
| Standard English | A | `on_evidence`: NaijaLLM only for a suspect name | `en` |
| Nigerian English | B | `always` | `en` |
| Yoruba | C | `always` | `yo` |
| Igbo | D | `always` | `ig` |
| Hausa | E | `always` | `ha` |
| Nigerian Pidgin | F | `never` (NaijaLLM does not support Pidgin) | — |
| Mixed / code-switched | G | `never` (code-switching isn't documented) | — |
| Unknown | U | `never` (a language code is never forced) | — |

- Codes come only from `language-registry.ts`, never from model output. `assertNaijaCode` is the last check before any request.
- A code-switched turn counts as "mixed" unless `SPEECH_CODESWITCH=primary` is set.
- `SPEECH_ROUTE_POLICY` overrides the policies, for example `nigerian_english=on_evidence,yoruba=on_evidence`. A variety with no code can never go above `never`.

**Evidence for "suspect name"** (`name-intelligence.ts`) is independent of Gemini's own confidence. A name counts as suspect when it isn't a registered customer but sounds like one: "June" against "Juwon" gives sound key `jn` = `jn`, and titles such as Mama and Oga are ignored. It also counts when Gemini listed the name as uncertain *and* it matches nobody. Gemini's `uncertain` list is a hint and is never treated as a probability.

## Reconciliation rules (`transcription-quality.ts`)

Two hearings of the same recording are compared field by field:

| Disagreement | What happens |
|---|---|
| Two different amounts (total, paid, amount, unit price) | The field is cleared. Muyiwa asks the trader, and nothing is prepared. |
| Two different quantities | The specialist's value is kept, and the card says "heard as 3 and 2. Please check." |
| Two different names, one of them exactly a registered customer | The registered customer is used, and the card says "I also heard 'June'". |
| Two different names, neither registered | The specialist's name is kept. The planner asks whether to add the customer, and suggests sound-alike customers. |
| A field only one hearing has | It's kept, and shown on the card for confirmation. |

A customer, amount or quantity is never changed silently, and every write still needs the trader's confirmation.

## Gemini and NaijaLLM calls per turn

| Turn | Gemini | NaijaLLM |
|---|---|---|
| Routing off | 1 | 0 |
| Routing on, kept on Gemini (A without evidence, F, G, U) | 1 (pass 1 is reused) | 0 |
| Routed to NaijaLLM | 2 (pass 1 + text-only pass 2) | 1 |
| Routed, but NaijaLLM failed | 1 | 1 |
| Routed, but pass 2 failed | 2 | 1 |
| Retry of the same `client_turn_id` | 0 (replayed) | 0 |

The metric line `evt: "muyiwa_voice"` logs `inferences`, `specialist_calls`, `route`, `stt_provider`, `route_reason`, `fallback`, `lang_primary`, `lang_variety`, `name_evidence`, `transcript_disagreement` (WER between the two hearings), `conflicts`, `stt_ms`, `llm_ms`, `llm2_ms` and `ms`. It never logs transcript text, names or amounts.

## NaijaLLM contract (from https://asr.naijallm.com/llms.txt, read 2026-12-17)

- `POST https://asr.naijallm.com/v1/audio/transcriptions`, multipart: `file`, `language` (`en|yo|ig|ha`).
  - `model` and `response_format` are left at their documented defaults.
  - `prompt` and `temperature` aren't documented, so they aren't sent.
- `Authorization: Bearer ${NAIJA_ASR_KEY}`. The key is a server-side secret and is never logged.
- Response JSON: `text, language, duration, model, attribution`. Only `text` is used.
- Errors: `{error:{type,message,code,param,request_id}}`. Mapping:
  - 429 means rate-limited; 415 and 413 mean unsupported audio; 401 means not configured; 5xx means unavailable. Each of these keeps pass 1.
  - 422 `no_speech` gives an empty transcript, which also keeps pass 1.
- Formats sent: WebM, OGG, M4A (Safari). AAC/ADTS is not a listed format, so it's never sent. The limits are 25 MB and 5 minutes; MTA caps at 1.5 MB and 60 s anyway.
- Limits per key: 10 requests a minute (all endpoints), 1,000 a day, 120 STT audio minutes a day.
  - The adapter keeps a per-instance budget of 8 a minute (`NAIJA_ASR_PER_MINUTE`, capped at 10).
  - The budget only smooths bursts. Instances don't share memory; NaijaLLM's 429 is the real limit.
- **Attribution:** STT output must show the attribution line.
  - The reply carries `transcribed_by: "naijallm"`, and the chat shows the attribution under the trader's transcript.
  - The text is the documented line (`NAIJA_ATTRIBUTION`). The response's `attribution` field isn't described in the docs, so it isn't displayed.
- **Deliberate deviation on timeout:** the docs advise a client timeout of at least 300 s because of cold starts.
  - A trader can't wait that long, so the adapter stops after `NAIJA_ASR_TIMEOUT_SECONDS` (default 20, maximum 120) and keeps Gemini's transcript.
  - Expect fallbacks on cold starts. The evaluation script does use the full 300 s.
- **TTS:** Gemini (`gemini-tts.ts`) is still the default and only voice.
  - `TTS_PROVIDERS=gemini,naijallm` adds NaijaLLM's `/audio/speech` as a fallback, sending only the documented `input` and `language` fields. It returns MP3.
  - NaijaLLM is also the only voice for Yoruba replies (with `TTS_LANGUAGES=en,yo`).
  - Pidgin is never sent to NaijaLLM.
- **Reply language is not a routing decision.** See [LANGUAGE.md](LANGUAGE.md).

## Secrets

| Secret | Default | Meaning |
|---|---|---|
| `SPEECH_ROUTING` | off | `on` enables routing |
| `NAIJA_ASR_KEY` | — | NaijaLLM key. Without it, every route keeps Gemini (`specialist_not_configured`) |
| `SPEECH_ROUTE_POLICY` | registry defaults | per-variety `always`, `on_evidence` or `never` |
| `SPEECH_CODESWITCH` | `gemini` | `primary` sends code-switched speech by its main language |
| `NAIJA_ASR_TIMEOUT_SECONDS` | 20 | how long a turn waits for NaijaLLM |
| `NAIJA_ASR_PER_MINUTE` | 8 | local burst budget (≤ 10) |
| `NAIJA_ASR_MAX_SECONDS`, `NAIJA_ASR_FORMATS` | 300, `audio/webm,audio/ogg,audio/m4a` | narrow, never widen, what is sent |

## Progress codes (no migration needed)

These use the existing `interpreting` and `resolving_entities` stages with new detail codes:

- `interpreting:language`: listening and identifying the language
- `resolving_entities:names`: checking customer names
- `interpreting:select_provider`: choosing the speech engine
- `interpreting:specialist`: transcribing with the Nigerian-language model
- `interpreting:transcript`: understanding the request

Each code is emitted only when that step actually runs. The payloads carry codes only, never transcripts.

## Evaluating before trusting it

Routing thresholds and policies must be set from real MTA recordings, not assumptions. Gemini's accuracy on Nigerian speech has never been measured here, and NaijaLLM's hasn't been measured on MTA speech. NaijaLLM's published WER is high for Yoruba, Igbo and Hausa.

```
GEMINI_API_KEY=… NAIJA_ASR_KEY=… npm run eval:speech -- samples/speech/manifest.json
```

The script runs both recognisers on the same recordings. For each variety it reports:
- language-ID accuracy and routing accuracy;
- WER for each provider;
- customer-name, amount and quantity accuracy;
- latency and call counts.

Then set `SPEECH_ROUTE_POLICY` from the evidence. For example, if Gemini beats NaijaLLM on Yoruba, set `yoruba=on_evidence`.
