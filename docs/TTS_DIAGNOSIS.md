# Gemini TTS diagnosis (Prototype 1.3H, Stage A)

Goal: find the actual cause of the deployed `muyiwa_tts` failure from evidence, before changing any TTS code. **Status: the diagnostic tool is built and tested offline; it has not been run against Google, and the deployed logs have not been read.** The sandbox that built it has no Gemini key and cannot reach Google or the Supabase dashboard. Nothing below is a finding about Google's behaviour unless it says so.

## What is already established (read from the repository and the installed SDK, not from Google)
- `GeminiSpeechProvider` calls `ai.models.generateContent` with `speechMetadata` on the text part, `responseModalities: ["AUDIO"]` and a prebuilt voice (`gemini-tts.ts`).
- `@google/genai` 3.10.0 types accept that shape: `Part.speechMetadata` exists, so the code compiles. Compiling is not evidence that Google accepts it.
- The same SDK also exposes `ai.interactions` (the API Google's TTS page documents, with `speech_metadata`, `generation_config.speech_config`, audio `response_format`). So the Interactions API *is available* to us in the installed SDK.
- Google's current TTS documentation (retrieved 2026-12-18) shows only the Interactions API; it shows no `generateContent` TTS example. That is why a mismatch is plausible. It is a hypothesis.
- SDK retries: `generateContent` makes one attempt unless `retryOptions` is passed (we pass none; SDK default would be 5 attempts if enabled). The Interactions client has its own retry configuration; in an offline smoke test with the network blocked a single Interactions call took ~6.6 s to fail versus milliseconds for `fetch`, which suggests it retries connection errors by default. Not confirmed; matters for the "one inference per voice turn" rule before the Interactions API is ever adopted.
- The adapter already falls back to a no-style `generateContent` retry only when Google answers 400 mentioning `speech_metadata`/unknown name/invalid JSON.

## Step 1: read the deployed log (needs you)
Supabase dashboard → Edge Functions → `muyiwa` → Logs. Filter for `muyiwa_tts`. The line looks like
`{"evt":"muyiwa_tts","lang":"en","pace":"normal","provider":"gemini","model":"…","outcome":"unavailable","detail":"status 400: …","chars":…,"ms":…}`.
Copy 3–5 recent lines. `outcome` is one of `ok`, `not_configured`, `language_unsupported`, `rate_limited`, `timeout`, `unavailable`, `silent`. `detail` carries Google's own message (it never contains the key). Also check which model the function is using (`GEMINI_TTS_MODEL`; default `gemini-3.8-flash-lite-tts`) and that `TTS_LANGUAGES` includes the reply language.

## Step 2: run the diagnostic with your key (local machine)
```
GEMINI_API_KEY=... npm run tts:diagnose
```
~6 requests, spaced 3 s apart (free-tier quota is per project). It prints, per probe: HTTP status, Google's error text, `RetryInfo`/`Retry-After`, quota violation ids, returned audio type, and whether the WAV decodes to non-silent audio (files in `samples/tts-diagnose/`, git-ignored; `result.json` is written too). Probes:

| Probe | Question it answers |
|---|---|
| `models` | Which TTS models does this key see, and is the configured model listed with `generateContent` among its supported methods? |
| `rest_gc_style` | Does raw REST `generateContent` with the app's exact body (with `speechMetadata`) work? |
| `rest_gc_plain` | Does it work without the style field? |
| `sdk_adapter` | Does the app's own adapter work (separates our code/SDK use from Google's API)? |
| `rest_interactions` | Does the documented Interactions shape work over raw REST? |
| `sdk_interactions` | Does `ai.interactions.create` work with the installed SDK? |

The tool then prints a reading. Rules it applies (unit-tested): blame the request shape only if Interactions works and `generateContent` does not; if everything fails, blame key/model/region/quota first; flag silent audio as failure; if raw REST works but the adapter fails, the defect is ours.

## Step 3: decide (no code change until the evidence is in)
| Evidence | Action (each its own small change, separately tested) |
|---|---|
| `generateContent` works over REST and via the adapter | No adapter change; the deployed failure is configuration (model name, `TTS_LANGUAGES`, key, quota). Fix the setting. |
| Only the style field is rejected | Adapter already retries without it on a matching 400; confirm the log shows that detail; consider dropping `speechMetadata`. |
| `generateContent` fails, Interactions works | Add an Interactions-based adapter behind the existing `SpeechProvider` interface, keeping retries off, and keep the old one selectable. |
| 403 / model not found / `models` list lacks the model | Key permission, wrong model id, or region: a settings fix. |
| 429 | Quota. Read the `quota:` ids and the dashboard limits. No code change. |
| Audio returned but silent/garbled | Decoding or voice problem; compare the WAV headers printed. |

## Out of scope for Stage A
Provider router, Groq/OpenRouter research, migration 15, privacy/consent work, quota or second-project experiments. Each is its own later stage.
