# MTA Prototype 1.3 — Phase 1 architecture assessment

Date: 2026-12-18. Phase 1 only (audit, baseline, research). No implementation, migration, credential or provider change was made. Items are labelled **[code]** (read in the working tree today), **[run]** (executed today), **[docs]** (provider documentation read today; URLs at the end) or **[unverified]**.

## 1. Baseline on the current working tree [run]

| Suite | Result |
|---|---|
| `test:unit` (money) | 8/8 |
| `test:voice` | 116/116 |
| `test:muyiwa` (DB-backed, local Postgres 16) | 290/290 (280 prior + 10 TTS-diagnostic tests) |
| `test:analytics` | 23/23 |
| `test:agent-ui` | 10/10 |
| pgTAP (`test-local.sh`) | 582/582, 11 files |
| `tsc` app and functions, `eslint` | clean |

Not part of this baseline: the browser e2e suites (they need the stand-in stack and dev server; last run 2026-12-18 morning: analytics 30/30, agent 30/30, recovery 10/10, voice 24/24, forecast 4/4 per viewport) and the HTTP integrity suite (88/88). I will rerun them at the start of Phase 2 rather than quote them as current. The repository is not under git, so "baseline" is the folder as it stands.

## 2. Existing architecture, as relevant to 1.3 [code]

```
Browser (Next.js on Cloudflare Workers)
  tap-to-speak: MediaRecorder (webm/opus, 32 kbps, 1 s chunks held in memory) + client VAD/endpointing (vad.ts, adaptive.ts)
  Live Mode: AudioWorklet "mta-capture" PCM -> resample 16 kHz -> local wake word (ONNX, DTW) + preroll; reducer in live.ts
  one blob per utterance ──POST──▶ /functions/v1/muyiwa            (client_turn_id = idempotency key)
  Realtime private topic muyiwa:<user_id> (events turn, task) ◀──┐
Edge Function muyiwa (single esbuild bundle)                      │
  engine ─ planner ─ agent/run ─ speech (TTS)                      │
   │ IntentProvider / SttProvider / SpeechProvider interfaces      │
   ├─ Gemini: extract (text, audio+language ID in ONE call), narrate, search, TTS
   └─ NaijaLLM: STT (en/yo/ig/ha), TTS (optional)
  RPCs (allow-listed) ──▶ Postgres: ledger, assistant_turns, agent_tasks, analytics_*  ───┘
```

Entry points: `muyiwa/index.ts` (only place providers and env are built), `engine.ts` (`handleMessage`, `handleDecision`, `handleResumeTask`, voice branch), `speech/router.ts` (language policy), `agent/run.ts` (analysis tasks).

**Language identification today.** Pass 1 is a single Gemini call on the complete utterance that returns transcript, interpretation and spoken-language variety together; if policy says so, pass 2 sends the same audio to NaijaLLM and re-extracts from its transcript. That is "full-utterance identification", it costs one Gemini call per voice turn, and it never sees audio while the user is still speaking.

**Audio capture.** The tap-to-speak path records compressed chunks every second but keeps them local and uploads once at the end; nothing is streamed. The Live Mode path already produces raw PCM and resamples to 16 kHz for wake detection, so a PCM stream *could* be fed from there, but no transport to a server exists. The Edge Function is request/response.

**Task orchestration.** The "worker" is the single Edge Function request that started or resumed the task (at most 4 read-only analytics steps, `MAX_STEPS = 4`), not a separate process. `agent_tasks` has statuses `received … completed/failed/cancelled`, `control none|pause|cancel`, `lease_until` (60 s), `seq`, JSON `plan/steps_done/events`. There is no worker id, no fencing token, no per-instruction version and no `modifying` state.

**Existing assets to build on:** idempotent turns, Realtime events, task progress events, `relation` column (DB only), 3-message typed queue, language locking, adaptive endpointing, pre-roll, wake runtime, per-provider failure vocabulary, injectable `fetch` in adapters, e2e stand-in with fault-injection potential.

## 3. Mismatches with the directive (read before approving)

1. **OpenRouter and Plotweaver do not exist in this repository.** No adapter, script, test or doc (only my own recent notes mention them). The directive says "existing OpenRouter testing work" and "existing OpenRouter API key". If that work exists elsewhere, I need it (scripts, model list, results); otherwise Phase 5 starts from zero. I have not added any credential.
2. **Cost policy conflict.** The 2026-12-18 morning directive made `AI_COST_POLICY=free_only` the default and ruled out paid inference. This directive budgets $8 of paid OpenRouter credit. I need an explicit statement of which governs. Proposed reconciliation: `AI_COST_POLICY=budgeted` with a hard ceiling (default $0 until you raise it), OpenRouter only, per-request ceiling, kill switch, and spend read from each response's `usage.cost`.
3. **Continuous-audio privacy rule.** Earlier 1.3 text: "Audio is not automatically transmitted continuously to Gemini; sleep mode sends nothing." Streaming identification means audio goes to Google *while the user speaks*. Acceptable only if gated: sleep/idle sends nothing; after the wake phrase or tap, audio is streamed for that utterance only; nothing between utterances. This must be a stated rule, plus the consent work already conditionally approved.
4. **Free-tier data use.** `gemini-transcribe-live-1` has a free tier, but the model page says free-tier content is "used to improve our products"; paid tier is not [docs]. Business speech from traders (names, amounts) would be in that pool unless billing is enabled. This needs your decision and privacy-notice wording before any real user audio is streamed.
5. **Stage A (TTS) is still open.** The diagnostic exists but has not been run against Google, and the deployed logs have not been read. The TTS root cause remains unknown.
6. **Remote database state is unknown to me.** The handoff says migrations 9–14 are not applied to the MTA-Hackathon project. I cannot check; please confirm.

## 4. Provider research (documentation only; nothing called live)

### Gemini Live transcription (`gemini-transcribe-live-1`) [docs]
- Streams interim and final transcripts over the Live API; 88 languages with automatic language detection and code-switching; text-only output; no diarization, word timestamps or function calling.
- Input: raw 16-bit PCM at 8 or 16 kHz; sessions up to 10 minutes; 32,768 input tokens.
- Pricing: free tier exists; paid audio input about $0.0038/min plus text output about $0.0026/min (about $0.0064/min blended). Rate limits are not stated on the model page.
- Languages: Hausa (`ha-NG`) is listed in the visible table; **Yoruba, Igbo and Nigerian Pidgin are not in the table I could read** (the page says the table is partial, so the full 88 is **[unverified]**). Whether it handles Nigerian English well is unknown.
- Language tag: Vertex documentation says a BCP-47 `language_code` is returned per utterance/segment in VERBATIM mode. The Gemini-API page that would show the exact event fields was not retrievable (indexed as empty), so **the event schema and whether the tag exists on the Gemini API are [unverified]**.
- Model id inconsistency: some pages show `gemini-3.5-transcribe-live`, others `gemini-transcribe-live-1`. The real id must come from a `models` listing with your key.
- This is a *transcriber that also tags language*, not a dedicated language-identification service. It cannot be assumed to identify Yoruba or Pidgin; it may transcribe them into the wrong language and tag them confidently. That must be measured.
- Browser use needs the key kept out of the page: the installed SDK (3.10.0) has `ai.live` and an auth-token class, which suggests ephemeral tokens are available; the exact lifetime and limits are **[unverified]**. Relaying a WebSocket through an Edge Function is not something I have verified either.

### OpenRouter [docs]
- Dedicated STT: `POST /api/v1/audio/transcriptions` (multipart, or JSON `input_audio` base64 + format); catalog via `GET /api/v1/models?output_modalities=transcription`. The ordinary chat endpoint is documented as the multimodal-analysis path, not the transcription path.
- `language` is ISO-639-1 (so no Yoruba-versus-Pidgin distinction); auto-detect when omitted; a detected `language` field only with `verbose_json` and only if the provider reports it; response always has `text` and `usage` (seconds, tokens, `cost`). Multipart cap 25 MB; upstream providers time out at 60 s. STT models are priced per model; whether any STT model is free is not stated.
- Limits: free (`:free`) models 20 requests/min, with a daily cap of 50 (under 10 credits bought) or 1,000; paid models have no platform-level cap but upstream providers limit; extra keys or accounts do not raise limits; a negative balance returns 402 even for free models; 429 may come from OpenRouter or the upstream provider; successful responses carry no rate-limit headers; `GET /api/v1/key` shows free-model daily usage and is itself per-IP rate limited. So concurrency tests (1/5/10/20/30) measure what the upstream will tolerate on that day; they do not establish capacity.
- Which STT models handle Yoruba/Igbo/Hausa/Pidgin is unknown until the catalog and real recordings are tested.

### NaijaLLM [docs, from earlier sessions]
STT and TTS for en/yo/ig/ha only; no Pidgin; 10 req/min and 1,000/day per key; no streaming documented. Unchanged.

## 5. Language-routing options (the "streaming investigation")

| Option | How | Extra provider calls per utterance | Latency to a routing decision | Main risks |
|---|---|---|---|---|
| A. Full utterance, one call (today) | Existing pass 1 | 0 | after speech ends + model time | decides late; already built and tested |
| B. Short-window classification | Send the first ~3 s as a separate request | +1 | about 3 s + model time, only for long utterances | doubles Gemini requests (free tier ≈ 15 RPM) and adds a second model call per turn; chunk may be too short; not streaming |
| C. Streaming transcription (`gemini-transcribe-live-1`) | WebSocket session while the user speaks | 0 extra requests, but one session per utterance and a second pass is still needed for extraction | first interim text within about a second (unmeasured) | coverage of Yoruba/Igbo/Pidgin unknown; free-tier data use; session/rate limits unstated; needs PCM path and token flow; privacy rule above |

My recommendation: **do not build a streaming layer yet.** First run a small, controlled real-credential experiment (Phase 3 spike) that sends the same Nigerian recordings through A, C, and one OpenRouter STT model and records language tag, transcript errors on names/numbers, latency and cost. Choose from measurements. Do not label option B "streaming".

## 6. Architecture I propose (routing owned by MTA)

```
 Conversation controller (browser + server task state; independent of any provider)
   input events: speech start/end, interim text, user instruction, interrupt
   owns: turn id, correlation id, cancel tokens, task version, queue
        │
 RoutingPolicy (pure, deterministic, unit-testable)
   inputs: language evidence (any source) + user preference + capabilities + health + budget
   output: route {lid, asr, extract, narrate, tts} or "degraded"
        │
 Provider registry (capabilities, languages, streaming, structured output, timeouts, cost) + health/breaker (Postgres)
        │
 Adapters: Gemini · NaijaLLM · OpenRouter (text + STT) · [Plotweaver optional, later]
```
Language evidence is a normalized object (spoken language, secondary languages, variety, code-switch flag, confidence, source, requires_more_audio) separate from the reply language, with named-entity spans excluded from language scoring so "Juwon" cannot flip an English sentence to Yoruba. Names keep canonical spelling from the customer/product cache; no automatic normalization. An irreversible routing decision is never made from one low-confidence prediction: low confidence falls back to the existing single-call path (option A).

Task layer changes needed (justified by the code facts in section 2): a monotonically increasing task version and a fencing token (worker id) checked on every checkpoint/finish; `finish` must respect a pending cancel; `claim` must not discard a pending cancel; instruction records (versioned, ordered, with a classification: modify / add step / separate task / replan / follow-up); an explicit `modifying` state; dependency tags on steps so a modification invalidates only downstream results. These need **migration 15** (and later 16 for provider health/usage/budget); neither is written yet. The earlier provider-router design (`PROVIDER_ROUTER_DESIGN.md`) folds into this.

Status mapping of the requested states onto today's: queued=`queued`, interpreting=`understanding/planning`, executing=`retrieving/executing`, awaiting_confirmation (exists), paused (exists), cancelled/completed/failed (exist), **missing:** modifying, cancelling (currently an unrecorded `control` flag), recovering (currently inferred from a lapsed lease in the UI).

## 7. Unresolved Prototype 1.2 defects (status today)

| Defect | Status |
|---|---|
| Worker finishing after a cancel request is marked completed | Open (`agent_task_finish` ignores `control`) |
| Cancel issued while the worker is dead is dropped on resume (`agent_task_claim` clears control) | Open; UI Cancel works around it |
| Resumed worker doesn't verify authoritative state before each step | Partly: checkpoint returns stop flags, but no fencing, so a stale second worker can still write |
| Analytics stale-data/network-error states not exercised | Open |
| `muyiwa_tts` failure | Open; diagnostic ready, not run |
| Gemini/NaijaLLM never exercised live; bundle never booted under Deno; no real-device voice test | Open (no credentials/devices here) |
| Migrations 9–14 not applied remotely | Unknown to me; please confirm |
| Pidgin/Yoruba wording not reviewed by native speakers | Open |
| Wake accuracy only measured on synthetic speech | Open |
| No Nigerian speech test set exists (`samples/` holds only examples and a manifest template) | Open; the directive's section 9 cannot be measured until recordings exist |

## 8. Revised phase plan (each phase tested before the next; approvals marked)

1. **Phase 1** — this document. *Done.*
2. **Phase 2 — reliability fixes (no new provider):** migration 15 (task version, fencing, durable cancel, `modifying`), fix `finish`/`claim`, analytics stale/error states, rerun all e2e. Needs your approval to create the migration.
3. **Phase 3 — language routing:** first the real-credential comparison spike (needs your Gemini key, recordings, and the data-use decision); then the controller/RoutingPolicy with fake adapters. Streaming only if measurements justify it.
4. **Phase 4 — registry and router (flag off by default).**
5. **Phase 5 — OpenRouter (needs the cost-policy decision and a budget ceiling) with a load-test script capped by dollars, not time.**
6. **Phase 6 — interruption, task modification, queue.**
7. **Phase 7 — telemetry and tests.** (Correlation ids and the measurement points in section 11 of the directive.)
8. **Phase 8 — real-provider and real-device validation** (only where credentials/devices exist; otherwise reported as not run).

Telemetry will start in Phase 2 for the measures that are already observable (task step time, provider latency per call) so a real baseline exists before optimisation; the 1.3 latency targets (e.g. greeting under 100 ms) have no baseline yet and I will not report an improvement without one.

## 9. What I need from you

1. Cost policy: does the $8 OpenRouter budget supersede `free_only`, for OpenRouter only? Proposed ceiling and kill switch above.
2. Where is the existing OpenRouter work (scripts, model list, results)? It is not in this repository.
3. Decision on streaming user speech to Gemini under the free tier's data-use terms (or enabling billing on the Gemini project).
4. Stage A inputs: 3–5 `muyiwa_tts` log lines and the output of `npm run tts:diagnose`.
5. Are migrations 9–14 applied on the MTA-Hackathon project?
6. Who will record the Nigerian speech set (English, Nigerian English, Pidgin, Yoruba, Igbo, Hausa, code-switching; names; numbers; noise), and may I define the manifest and protocol?
7. Approval to start Phase 2, including creating migration 15 for local testing only (nothing applied remotely).

## Sources
- https://aistudio.google.com/docs/models/gemini-transcribe-live-1
- https://ai.google.dev/gemini-api/docs/live-api/live-transcribe
- https://docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1
- https://openrouter.ai/docs/guides/overview/multimodal/stt
- https://openrouter.ai/docs/api-reference/limits
- https://openrouter.ai/docs/guides/overview/multimodal/audio

## Phase 2 update (2026-12-18)

Phase 2 completed per `docs/PHASE_2_REPORT.md`: the four confirmed task-engine defects are fixed in local migration 15 and the runner, analytics states are explicit, and all suites pass. Recommended next: Phase 3 (speech dataset manifest and provider experiments), pending authorisation.
