# MTA engineering journal: problems met, decisions made

Material for the Kwara AI Summit 2.0 assessment. This journal records real problems from building MTA and Muyiwa, the decisions they led to, and the trade-offs behind those decisions. Entries marked **[Chib: add]** need details only Chib has, such as dates, recordings and observations. Nothing here claims a measurement that hasn't been made.

The thread through every entry: **MTA isn't a wrapper around a model.** It is a system built around how Nigerian traders actually talk. The model interprets, deterministic code decides, the database is the source of truth, and the trader confirms every write.

---

## 1. Money must never come from the model
- **Problem.** An LLM can misread "85k" or invent a total. In a ledger, one wrong number costs trust.
- **Decision.**
  - Gemini only extracts intent and fields.
  - A deterministic planner prepares an operation through allow-listed PostgreSQL functions, stored in integer kobo.
  - The trader confirms a card, and only then is the write executed (single use, expiring, idempotent, re-validated).
  - Amount words ("egberun marun", "50k") are re-parsed by code and checked against the model's number.
- **Trade-off.** Every write takes an extra tap or "yes, save it". That was accepted on purpose.

## 2. Model availability and free-tier quotas
- **Problem.** `gemini-3.8-flash` returned 503s and timeouts during live tests. The free tier allows about 15 requests a minute.
- **Decision.**
  - Switched to `gemini-3.1-flash-lite`.
  - Paced the evaluation script.
  - Voice turns never retry silently; the browser keeps the recording for an explicit Retry.
- **Result.** The typed evaluation passed 26/26 (en 9, pcm 6, yo 9, mixed 2) on flash-lite.

## 3. A production bug found through observability, not guessing
- **Problem.** The live app answered every message with "Something went wrong."
- **Decision.**
  - Added stage-tagged error logs that carry no names or amounts.
  - The logs showed `42501 permission denied for table assistant_messages`: `service_role` had no default grants on the project.
  - Migration 8 grants only the minimum needed.
- **Lesson.** The privacy-safe diagnostics paid for themselves the first time they were used.

## 4. Voice-first interaction
- **Problem.** Traders' hands are busy, and typing Yoruba tone marks is slow.
- **Decision.**
  - One completed recording becomes one request. Nothing is streamed while recording.
  - End of speech is detected on the device.
  - Confirmation by voice is accepted only for the card in Muyiwa's last message, and only with a strict en/pcm/yo yes-lexicon.
- **Bug caught by a real-browser test.** Gaps between syllables reset speech detection. This was fixed before shipping.

## 5. Spoken replies: honest language coverage
- **Problem.** Gemini TTS doesn't list Yoruba or Pidgin.
- **Decision.**
  - English is spoken.
  - Yoruba is never sent to a TTS that doesn't support it, so it stays as text.
  - Pidgin is off until native speakers approve it.
  - Amounts are turned into words in code, so the voice can't misread "₦50,000".

## 6. Gemini mishears Nigerian names, accents and code-switching
- **Problem.** General-purpose speech recognition mishears Nigerian proper names. Example: "Juwon bought three bags of rice" transcribed as "June bought…". **[Chib: add real examples from testing, with dates.]** A misheard customer means a debt recorded against the wrong person.
- **Decision.** Business-aware name intelligence, deterministic and with no model call:
  - Each heard name is compared against *this trader's* registered customers.
  - A sound key tuned to how English-trained ASR mishears Nigerian names: vowels and glides carry little weight, gb→b, kp→p, ph→f. "June" and "Juwon" share the key `jn`. Titles (Mama, Oga, Alhaji) are ignored.
  - A name that isn't registered but sounds like one who is counts as **suspect**. Muyiwa offers the registered customer as a choice; it never switches customers silently.
- **Trade-off.** A genuinely new customer called "Jane" will also be offered "Juwon" as an option. That costs one tap, which is cheaper than a debt on the wrong account.

## 7. Choosing and checking a specialist recogniser (NaijaLLM)
- **Problem.** Nigerian English, Yoruba, Igbo and Hausa may be recognised better by a model trained on Nigerian speech.
- **What happened.**
  1. The first search for the API found no public docs. Claude refused to guess the request format, because a wrong guess would fail live in front of the judges.
  2. Chib then found the official docs (https://asr.naijallm.com/llms.txt). The adapter was written against that contract only.
- **What the docs changed:**
  - **No automatic language detection.** A language code is required, so something must identify the language first. That makes a Gemini-first identification step necessary, not optional.
  - **No Pidgin.** Pidgin is never sent to NaijaLLM.
  - **Attribution is required** wherever NaijaLLM output is shown. The chat now shows it under transcripts NaijaLLM produced.
  - **Cold starts can take 1–2 minutes** (the docs advise a 300 s timeout). A trader can't wait that long, so a voice turn waits at most 20 s and then keeps Gemini's transcript. This was a deliberate deviation.
  - **10 requests a minute per key, shared across all endpoints.** A small local budget avoids bursts, and a 429 simply means "keep Gemini".
- **Caution.** NaijaLLM's published WER is high for Yoruba (57.5%), Igbo (43.8%) and Hausa (35.0%), and it hasn't been measured for Nigerian English. *(These figures come from the NaijaLLM site as reported by Chib; they aren't on the `llms.txt` page.)* So no route is trusted until it's measured on MTA recordings.

## 8. Adaptive multilingual speech routing
- **Decision.** Choose the recogniser per turn, from the linguistic context and the reliability of the transcript:
  - Gemini pass 1 transcribes, interprets and classifies the speech (8 varieties) in **one** call.
  - The variety is validated against a closed enum. Only a fixed registry turns it into an API language code, so model text never becomes an API parameter.
  - Standard English stays on Gemini unless the name check finds a suspect name.
  - Nigerian English, Yoruba, Igbo and Hausa may be re-transcribed by NaijaLLM.
  - Pidgin, mixed and unknown speech stay on Gemini.
  - The same in-memory recording is reused, so the trader never records again.
- **Two hearings, one truth.**
  - When Gemini and NaijaLLM disagree on an amount, the amount is cleared and Muyiwa asks.
  - A quantity disagreement is flagged on the card.
  - A name disagreement is settled only by the trader's own customer list, and the card says so.
- **Safety.** Routing can only improve a turn: any specialist or second-pass failure falls back to the first pass, which is already valid. It ships switched **off** and is enabled with one secret.
- **Cost trade-off.**
  - A routed turn costs 2 Gemini calls and 1 NaijaLLM call; a kept turn costs 1 Gemini call, as before.
  - On a 15-per-minute free tier, that halves voice throughput for routed languages.
  - So per-language policy is configurable (`always`, `on_evidence`, `never`).

## 9. Evaluate before you trust
- **Decision.** `npm run eval:speech` runs both recognisers on the *same* real recordings. For each language variety it reports:
  - language-ID and routing accuracy;
  - WER for each provider;
  - customer-name, amount and quantity accuracy;
  - latency and call counts.
- Routing policy is set from those results, not from assumptions.
- **Status:** **[Chib: add results once recordings exist.]** As of 17 December 2026, no accuracy numbers have been measured on real MTA audio.

## 10. A customer's name must not change the seller's language
- **Problem.** Muyiwa took its reply language from each message's detected language. A Yoruba-origin name in an English or Pidgin sentence ("Juwon bought three bags of rice") could flip the reply into Yoruba. A Nigerian seller serves customers from every background without changing their own language. **[Chib: add the screenshot and date.]**
- **Principle.** Understanding what was said, identifying who it's about, and choosing the language to reply in are three separate tasks, with three separate language dimensions:
  - the conversation language;
  - the utterance language;
  - the entity (name) language.
- **Decision.**
  - A deterministic language lock: the reply language is the conversation's established language, and it carries into new chats.
  - It changes on an explicit request ("speak Yoruba from now on"). It can also change on a clear first message, or (opt-in only) on a long, clear message in another supported language.
  - Names, numbers and amounts are removed before any language evidence is counted.
  - Gemini's prompt was also told to judge language from grammar, not names. That only helps accuracy; the code enforces the rule.
- **Honesty about coverage.** Igbo and Hausa are understood but not yet replied in, because there are no reviewed templates. When asked for them, Muyiwa says so instead of pretending.
- **Verification.** 10 regression scenarios run end to end. The scripted model deliberately mislabels sentences that contain foreign names. Putting the old per-message behaviour back fails 10 tests.

## 11. Voice replies failing silently
- **Problem.** Gemini TTS answered "voice isn't available" with no reason. Every Google error had been collapsed into one code.
- **Decision.**
  - The real status and error text now go to the logs and to `npm run tts:muyiwa`.
  - If Google rejects the style-metadata field, the request is retried once without it.
  - NaijaLLM TTS was added as an *optional* fallback voice (`TTS_PROVIDERS=gemini,naijallm`). It also makes Yoruba speech possible, which Gemini TTS doesn't list.
  - Gemini TTS stays the default. **[Chib: add the actual Google error once seen.]**

## 12. From chatbot with a mic to an agent you can watch working
- **Problem.** The microphone, the progress bubble, the confirmation card and the voice each tracked their own state. So the screen could say Muyiwa was "working" after the backend had already failed.
- **Decision.** One agent lifecycle, *derived* on every render from the real sources:
  - the recorder and the in-flight request;
  - the backend progress events;
  - the card status and the speaker.
- Every visual (the presence orb, the mic, the floating pill, the labels) reads only that lifecycle.
- **No invented activity.** There's no "verifying" state and no percentage, because the backend reports neither. Before the first real event, the only label is "Sending…".
- **Performance.** The visuals are CSS only, using transform and opacity. Idle runs no animation, and reduced motion is respected. No new dependency was added (the app had no animation library).
- **Trade-off.** The speaking animation isn't audio-reactive: routing the audio element through Web Audio is unreliable on iOS Safari, and a frozen or silent reply would be worse than plain bars.

## 13. Honest language tiers
- **Problem.** Saying "English, Pidgin and Yoruba" treated every language as equally supported, which wasn't true. Each language has different capabilities: listening, understanding, replying and speaking.
- **Decision.**
  - One shared capability registry, used by both the backend and the app, records each capability *and how it's known*: live-checked, unit-tested or unavailable.
  - Tiers: Primary (English, Nigerian English, Yoruba), Beta (Pidgin, Igbo, Hausa) and Unsupported.
  - Igbo and Hausa are listened to but not yet replied in, and Muyiwa says so explicitly instead of silently switching to English.
  - Unsupported languages get a clear refusal.
- **Status.** As of 17 December no speech capability has been verified live. **[Chib: update the registry once a language is tested live.]**

## 14. An identity, not a status dot
- **Problem.** The first presence design was a green circle with coloured borders. It communicated state, but nobody would recognise it as *someone*.
- **Decision.** Chib approved an illustrated character as the direction.
  - It was cut out with a local segmentation model and kept so his cap rises above the disc. That silhouette survives at 28 px.
  - The status ring was moved behind the cap, so he always stands in front of his own status.
  - Colours now have one meaning each.
- **Detail found in testing.** In the browser, the ring sat off-centre. React drops `left`/`top` when a style object also contains `inset`. It was measured with `getBoundingClientRect` in headless Chrome and fixed, not guessed.

## 15. A waveform that cannot lie
- **Problem.** Most "AI voice" animations are random bars, which would contradict MTA's rule that the interface never fakes activity.
- **Decision.**
  - **Listening:** the microphone analyser's frequency bands.
  - **Speaking:** the reply audio is decoded once into a loudness envelope and read at the audio element's playback time.
  - Playback deliberately does *not* go through Web Audio, because routing an `<audio>` element through an AudioContext can silence it on iOS.
- **Verified.** Chrome with a fake microphone produced changing canvas pixels, and the decode path behaved correctly: silence gave 0 and tone gave 0.26.

## 16. Talking without tapping, without listening in secret
- **Decision.** Live Agent mode re-opens the microphone only when nothing is happening, and keeps audio on the device until a sentence ends.
  - It pauses when the app is hidden.
  - The mic state is always on screen.
  - The opening greeting is local, so it costs no Gemini call.
- **Trade-off.** No barge-in yet: Muyiwa's own voice through the speaker could make him interrupt himself. Instead, tapping him stops his speech, and only the audio stops; saved records are never affected.

## 17. Listening that adapts, measurably
- **Problem.** A fixed 1.9 s pause cuts off traders who pause mid-sentence, and keeps quick speakers waiting.
- **Decision.** No new AI model. A bounded statistical rule learns from the trader's own pauses between words:
  - it needs a minimum of 5 utterances before changing anything;
  - each step moves at most 250 ms, always within safe limits;
  - there's a manual offset and a reset;
  - Settings says exactly what has been learned.
- **Status.** No accuracy claim yet. **[Chib: compare premature cut-offs before and after, on real use.]**

## 18. Four language settings, not one
- **Problem.** Picking "Yoruba" on a welcome screen could have silently forced Yoruba speech recognition and Yoruba replies.
- **Decision.** These are kept as separate settings:
  - app language;
  - assistant reply language;
  - speech recognition (automatic, routed per recording);
  - spoken replies.
- The interface language is stored on the device (cookie and storage, with a random device id and no fingerprinting) and in the account (`user_preferences`, own-row RLS), so returning users and new devices skip onboarding.

## 19. An assistant that can just answer
- **Problem.** "I can't help with that" for every question outside the ledger made Muyiwa feel like a form, not an assistant.
- **Decision.** Add a `general` intent with a short `answer`, filled in the same single Gemini call that already classifies the message, so there are no extra requests.
- **Guards.**
  - Never state this trader's figures (those come from the database).
  - Say "I can't check that" for live data such as weather or prices.
  - The validator drops any answer attached to a non-general intent.
  - The app labels these replies "not from your records".
- A side question no longer throws away an open request.

## 20. A wake word nobody had to train
- **Problem.** Traders choose the assistant's name, so no pretrained wake word fits. Browser speech recognition would stream audio off the device.
- **First attempt.** MFCC features and dynamic time warping. On synthetic speech it separated the phrase from other phrases well in quiet, but failed 100% of noisy positives (even 20 dB white noise). Rejected.
- **Decision.** Keep the "say it three times" design, but describe audio with a pretrained general speech embedding (openWakeWord's Apache-2.0 feature models, run locally with ONNX Runtime Web).
- **Result.** On synthetic voices with noise and background talk: 0 false accepts across 6 phrases, and 0–2 false rejects out of 25 (the misses were under background talk). The model stores numbers, not audio.
- **Status.** **[Chib: test with your own voice, a headset, and in a noisy market setting; record misses and false wakes per hour.]**

## 21. Sleeping honestly
- **Problem.** An always-open microphone is both a privacy risk and a battery cost. A mute icon that lies is worse.
- **Decision.** Live Mode is a small pure state machine: listening, sleeping, waking, paused.
- It never sleeps during a request, a waiting confirmation, while Muyiwa is speaking, or while the trader is talking. The idle clock restarts when each of these ends.
- The status line is generated from one function that says exactly what the microphone is doing: conversation, wake phrase only on this device, or off.

## 22. Devices
- The trader can pick a microphone and speaker (headsets, USB mics). The choice is stored per browser, because device ids are meaningless elsewhere.
- If the chosen device disappears, the default is used and a notice says so.
- **Status.** Real hardware not tested. **[Chib: Bluetooth headset, wired earphones, USB mic.]**

## 23. Typing while busy
- Up to 3 messages typed during a request are queued visibly and sent in order, instead of being blocked or silently lost.

---

### Testing record (Claude's workspace; no live network to Google or NaijaLLM)
- **Prototype 1.1 (17 Dec):**
  - 377/377 pgTAP tests (migration 11 added 9);
  - 245/245 Muyiwa tests (7 for general intelligence);
  - 97/97 voice tests (wake engine on synthetic fixtures, segmenter, Live state machine, devices and preferences);
  - typecheck, lint, Next build, OpenNext build; the function bundle boots under Deno;
  - headless-Chrome checks with a synthetic voice as the microphone: enrollment, wake by phrase, no false wake, automatic sleep. Synthetic only — no real voices or devices.
- 368/368 pgTAP database tests and 238/238 Muyiwa tests. The routing tests use real PostgreSQL with a scripted Gemini and a scripted NaijaLLM.
- 62/62 voice, agent, preference and waveform tests, plus scripted headless-Chrome checks of the welcome, settings and Live flows (fake microphone), 8/8 money tests, typecheck, lint, the Next build and the OpenNext build.
- Mutation checks: a version that silently picked one of two amounts, and one that sent Pidgin to NaijaLLM, were both caught by the tests.
- The function bundle boots under Deno.
- **Not verified live:** Gemini language identification, NaijaLLM requests and response, latency and cold starts.

---

## Prototype 1.2 (17 Dec): agentic analysis, analytics workspace, live lookups, wake + request

**Decision: Gemini plans, code executes.** The analysis spec rides in the same single extraction call as the intent; steps, queries and numbers are code and SQL. Letting the model call tools freely would have cost extra calls on a 15 requests-per-minute free tier and given it a path to figures; a validated spec costs nothing extra and can be tested.

**Decision: "operating result", not profit.** Sales do not reduce stock and cost is a single current value, so revenue − expenses is exact but is not profit. Gross profit is shown only for linked lines with known cost, with coverage.

**Decision: model wording must be grounded.** A narration is accepted only if every number in it appears in the facts it was given. Failed experiment: facts whose money keys lacked `_kobo` could not be converted, so honest model figures were rejected; fixed by naming every money delta `*_kobo`.

**Failed or corrected along the way**
- A stop request dropped the step that had just finished (the checkpoint returned control before recording it). Fixed in the migration: a stopping checkpoint still records `p_done`.
- "cancel that" was swallowed by the old explicit-cancellation path; task controls are now interpreted first, and only when a task exists.
- `next build` failed with a workerd `SQLITE_BUSY`; moving `.wrangler/state` aside fixes it.
- Tests that needed the database silently skipped when `PGHOST` was unset (80 passed / 33 skipped); the real count needs `PGHOST`.
- Node strip-only TypeScript rejects parameter properties; the pre-roll class uses explicit fields.

**Wake + request.** The wake check cuts bursts at 2.5 s and ignored the rest of the sentence, so "Hey Muyiwa, how much did I sell today?" lost its request. A second, bounded segmenter now follows the whole utterance. Unverified with real voices: whether the subsequence-DTW match fires reliably when the phrase is followed by speech.

**Not done.** Voice/engine support for queue and modify relations; real-device validation of anything audio.

## 1.2 integration validation (2026-12-18)

See `docs/VALIDATION_1_2.md`. Highlights: 13 defects found and fixed (migration 14, mobile layout, interrupted tasks, microphone disconnect, voice dock overlap); 582 pgTAP, 88 HTTP integrity checks, browser suites on desktop and mobile viewport all pass against a local stand-in (real Postgres + RLS, scripted provider). Gemini, NaijaLLM, Deno and real devices were not available and are not claimed.

**Harness mistakes, not app bugs:** seed categories must be slugs; the welcome dialog covered login; a first "crash" simulation did not crash anything because the stand-in kept running the request; an early disconnect assertion passed while the UI still said Listening and was tightened; several integrity assertions used wrong table names and passed vacuously until corrected.

## 1.3H decisions and Stage A (Gemini TTS diagnostic), 2026-12-18

**Decisions recorded (Chib, 2026-12-18):**
1. A second text vendor is approved, in this order for eligible text workloads: Gemini primary model → **Gemini alternative model tier (same-vendor failover first, explicitly)** → Groq (verified free model) → OpenRouter (pinned, verified free model) → honest degraded response. Groq/OpenRouter stay optional and unintegrated until verified. Claude API and any paid dependency are not approved. `AI_COST_POLICY=free_only` is the default.
2. Circuit-breaker state lives in **Postgres** (shared truth for health, cooldowns, failure counters, daily quota exhaustion); in-memory caching is only an optimisation; atomic RPCs; fail open if Postgres is unreachable.
3. Sending transcripts to another vendor is **conditionally approved**: only after the privacy notice is updated and a user consent/choice mechanism exists; disclose alternative providers, minimise data, never route silently. External routing stays disabled until then.
4. First step is the **real Gemini TTS diagnostic** (this entry). No TTS redesign on assumption.
5. **Second Google project for quota: skipped.** A legitimate separate staging/development project remains acceptable if Google's terms permit it; project duplication to circumvent quotas is not. Investigate actual quota allocation, increase options, billing implications and terms first.
Constraints: small independently testable stages; TTS diagnosis, router, privacy changes and quota experiments are never combined; provider retries must never duplicate financial writes; all integrations optional and reversible.

**Stage A: what was done.** Read the TTS adapter, the logging path (`muyiwa_tts` event), the installed SDK (3.10.0) types and runtime. Built `npm run tts:diagnose` (scripts/tts-diagnose.ts + scripts/lib/tts-diagnose-lib.ts) and `docs/TTS_DIAGNOSIS.md`. 10 offline unit tests pass (key never printed, WAV inspection, silence is not success, interpretation follows evidence). The TTS adapter itself is unchanged.

**What was NOT possible (stated plainly):** no Gemini key and no route to Google or the Supabase dashboard in the build sandbox, so the deployed `muyiwa_tts` logs were not read and no real request was sent. The root cause of the TTS failure is therefore **still unknown**. A smoke run with a dummy key only exercised the error paths (all probes failed with `fetch failed`, as expected offline); it is not evidence about Google.

**Findings from code and SDK (not from Google):** (a) `Part.speechMetadata` exists in 3.10.0, so the current request compiles; (b) `ai.interactions` exists in the same SDK, so an Interactions-based adapter would need no dependency change; (c) `generateContent` makes one attempt unless `retryOptions` is passed (we pass none), which resolves the earlier router-design uncertainty about hidden retries for that path; (d) the Interactions client has its own retry configuration and probably retries connection errors by default (observed ~6.6 s to fail offline; unconfirmed); (e) Google's TTS docs show only the Interactions API. Hypothesis, unconfirmed: the deployed failure is a `generateContent` shape/model mismatch; equally possible are a model-id, key, region, quota or `TTS_LANGUAGES` setting issue. The diagnostic distinguishes these.

**Trade-off noted:** a read-only diagnostic costs ~6 free-tier requests but avoids changing a working provider integration on a guess.

**Next (needs approval after results):** act on the diagnostic's reading (separate small change), then Stage B (Groq/OpenRouter research against official docs and the actual account dashboards).

## Prototype 1.3, Phase 1 (audit and baseline), 2026-12-18

Read-only phase; no code, migration or credential changed. Baseline on the current tree: unit 8, voice 116, muyiwa 290, analytics 23, agent-ui 10, pgTAP 582, tsc and eslint clean. Findings: OpenRouter and Plotweaver are absent from the repository; the task "worker" is the Edge Function request (no fencing, no instruction versions); finish ignores a pending cancel and claim drops it; capture is chunked locally but never streamed; current language ID is one full-utterance Gemini call. Research (documentation only): `gemini-transcribe-live-1` is a streaming transcriber with language tagging, free tier trains on data, Yoruba/Igbo/Pidgin not visible in its language table; OpenRouter has a dedicated STT endpoint with per-request `usage.cost`, free models limited to 20 RPM. Conflicts raised: free_only vs $8 paid budget, continuous-audio privacy rule, free-tier data use. Full detail: `docs/PROTOTYPE_1_3_ASSESSMENT.md`. Nothing here is measured provider behaviour.

## Prototype 1.3, Phase 2 (task reliability), 2026-12-18

Full report: `docs/PHASE_2_REPORT.md`. Migration 15 (local only, rollback in `supabase/rollbacks/`) adds worker fencing, durable cancel/pause, instruction versioning (`agent_task_revise`, not wired to the Edge Function), a transition guard trigger. Runner updated to carry token and version. Analytics gets explicit loading, updating, stale-error, partial-error and error states (`load-status.ts`).

**Decisions:** cancel always beats completion and failure; a pending pause never discards a finished result; resume cannot clear a cancel; fence token is not a secret; no live steering yet; `recovery.mjs` fixture bypasses the guard only inside its own transaction.

**Results:** unit 8, voice 116, muyiwa 302, analytics 35, agent-ui 10, pgTAP 657, rollback proof OK, typecheck/lint/bundle/build OK. Browser: analytics 30+30, analytics-states 27+27, agent 30+30, recovery 12+12, forecast 4+4, voice 24, integrity 100.

**Mistakes recorded:** reported baseline servers stopped using `ss` (not installed); stale baseline Next server served the first analytics-states run. Fixed, verified with `lsof`.

**Unresolved:** no real Supabase/Deno/Gemini/real-device test; transitional statuses still inferred; TTS Stage A open; remote migrations 9-14 unknown; nothing applied remotely. Stopped, awaiting authorisation for Phase 3.

## Prototype 1.3 + 1.4 (intelligence, interruption, inventory), 2026-12-18 evening

Authorised as one effort; testing and debugging handed to Chib. Full handoff: `docs/PROTOTYPE_1_3_1_4.md`.

**Built:**
- **Provider router** (`providers/`): capability chains, breaker (memory plus Postgres), bounded retry with jitter, deadline, budget guard ($8 cap, expiring, fail-closed), usage ledger.
- **Fallbacks**: Groq and OpenRouter text fallbacks; Groq Whisper fallback for voice.
- **Fast path**: rules for common requests, the same planner after it.
- **Focus and corrections**: the customer in focus, card corrections, "add another one".
- **Interrupt**: client AbortController → `req.signal` → model calls aborted; nothing new stored.
- **Analysis redirect**: migration 16 `agent_task_redirect`, CAS on instruction version, keeps steps when the period is unchanged.
- **Priority instruction queue** with 409 retry; new derived states; opt-in talk-over barge-in.
- **Inventory**: the `stock` operation kind with confirmation, movement log, sale decrement and reversal restore.
- **Debt reminders**: drafts that the trader sends.
- **Interface additions**: follow-up chips, reply badges, degraded banner, Insights panel, stock activity.

**Decisions:**
- Extended the existing derived agent state rather than adding a second state machine.
- Stock goes through the money confirmation path (same idempotency and audit).
- Sales reduce stock only on exact name match (no fuzzy matching on records).
- Fast path only for whole short messages; writes with a card pending go to the model.
- Correction during an analysis = abort the request (task paused), then redirect; Stop = cancel.
- No streaming claimed: providers are request/response.
- PlotWeaver not wired (no API contract found).
- OpenRouter cost treated as USD credits.

**Checks run (targeted, not a validation pass):**
- tsc for app and functions, eslint: clean.
- Unit suites: unit 8, voice 116, muyiwa 302, analytics 35, agent-ui 10.
- pgTAP 657.
- Function bundle builds.
- Migration 16 applied, rolled back and re-applied on a scratch DB. Stock, redirect and budget paths were smoke-tested in SQL.
- Tests changed only where behaviour intentionally changed (fast path, stock decrement, "transcribing").

**Not done or not verified:**
- No real Gemini, Groq, OpenRouter, Supabase or device run.
- `req.signal` behaviour on Supabase Edge is unknown.
- Browser E2E not rerun (per instruction).
- New Pidgin and Yoruba strings are unreviewed.
- TTS Stage A is still open.
- Remote migrations 9–16 are not applied by me.
