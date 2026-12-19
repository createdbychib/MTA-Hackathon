# Prototype 1.1: general intelligence, wake phrase, sleep, devices

What changed and how it was checked. Nothing here was tested on a real phone, a
real headset or with a real trader's voice. "Browser-tested" below means headless
Chrome fed a **synthetic** voice (espeak-ng) as its microphone.

## 1. General questions (same single Gemini call)
- A new intent, `general`, covers questions that aren't about the shop's records:
  general knowledge, explanations, business advice and short messages. The model
  writes a short `answer` in the conversation language. This is the same call that
  already classifies the message, so it costs no extra request.
- Rules in the prompt:
  - Never state anything about this trader's sales, debts, customers or stock.
    Those questions still go to the database intents.
  - It has no live data (weather, prices, exchange rates, news), so it says that
    plainly and doesn't invent numbers.
  - For health, legal or tax questions it gives careful general guidance.
- The validator keeps `answer` only for `general`, and caps it at 700 characters.
  An "answer" attached to a balance question is thrown away.
- The chat labels these replies "General answer — not from your records".
- A side question while Muyiwa is waiting for a missing detail (for example a
  sale total) is answered, and the open request stays. "50k" afterwards still
  completes the sale, without another model call.
- `unsupported` is now only for things Muyiwa can't do here: sending messages,
  deleting records, other people's data, code or SQL, and anything harmful.
- Token use was already recorded per turn (`in_tokens`, `out_tokens`,
  `audio_tokens` in the `muyiwa_message` / `muyiwa_voice` logs). That is unchanged.

## 2. Live Mode lifecycle (`src/lib/voice/live.ts`)
- The states are off, listening, sleeping, waking and paused. They live in a pure
  reducer, so every rule is unit-tested.
- Muyiwa sleeps after 2, 5, 10 or 15 minutes of no activity, or never (Settings;
  the setting syncs to the account).
- It never sleeps while any of these is happening:
  - a request is running;
  - a confirmation card is waiting;
  - it is speaking;
  - the trader is talking.
- The idle clock restarts when each of those ends. "Sleep" is also a button. It is
  refused mid-task.
- Going to sleep releases the conversation microphone.
- Hiding the tab still pauses Live Mode. Nothing listens in the background.

## 3. The wake phrase, on the device (`wake.ts`, `wake-embed.ts`, `wake-runtime.ts`)
- **Why not a ready-made wake word.** Pretrained engines need a model trained
  in advance for each word, so a trader-chosen name couldn't work. Browser speech
  recognition streams audio to a server, so it was ruled out too.
- **How it works.**
  - The trader says the phrase 3 times.
  - Each recording becomes a short sequence of speech embeddings: 96 numbers
    every 80 ms. The embeddings come from openWakeWord's Apache-2.0 feature
    models, run with ONNX Runtime Web (single-threaded wasm, same-origin).
  - The audio is discarded. Only those numbers are stored, in this browser and
    per account, at about 18 KB.
  - While Muyiwa sleeps, an AudioWorklet feeds a local speech segmenter. Each
    burst of speech is embedded and compared with the samples using
    subsequence dynamic time warping, then dropped.
  - The threshold comes from how consistently the trader said the phrase. It
    is clamped between 0.10 and 0.20, and Settings offers three sensitivities.
- **Enrollment.** A recording that doesn't match the other two (a cough, a
  different word) is identified, and only that one is asked for again. After
  saving, the trader can test it straight away.
- **Wake acknowledgement.** A short generated chime and a bright ring, then
  Muyiwa listens.
- **Avoiding self-triggers.**
  - The wake listener runs only while Muyiwa is asleep, and Muyiwa doesn't
    speak while asleep.
  - Echo cancellation is on.
  - In listening mode, the microphone re-opens only after a reply finishes
    (as before).
- **Honest status line.**
  - Sleeping with a phrase set up: "Mic on — listening only for “Hey Muyiwa”,
    on this device".
  - Sleeping without a phrase set up: "Microphone off" (tap to wake).
- **Limits.**
  - The phrase must come first. "Hey Muyiwa, how much did I sell?" wakes
    Muyiwa, but the request part isn't captured, so say it after the chime.
  - It is tuned to the enrolled voice.
  - Loud background talk can cause misses (see the numbers below).
  - It is not a trained detector with a published false-alarm rate.

### Synthetic evaluation (`npm run eval:wake`, needs espeak-ng)
- Each phrase was enrolled from 3 recordings with room noise.
- Positives:
  - 15 speed and pitch variants;
  - white noise at 25/20/15/10 dB;
  - background talk at 20/15/10 dB;
  - the phrase followed by a request.
- Negatives: 22–23 other phrases, including "hey Mama Tunde", "hey Juwon",
  "hey Mo", "hey Moyo", "hey Muyideen" and "hey Siri", plus noise and talk with
  no phrase.

| Phrase | False rejects (enrolled voice) | False accepts |
|---|---|---|
| Hey Muyiwa | 0/25 | 0/29 |
| Muyiwa | 0/25 | 0/29 |
| Hey Chinedu | 0/25 | 0/30 |
| Hey Tunde | 0/25 | 0/28 |
| Hey Adaeze | 2/25 (background talk 15 and 10 dB) | 0/29 |
| Adaeze | 2/25 | 0/29 |

- The closest call was "hey Muyideen" against "Hey Muyiwa": it scored 0.107
  against a threshold of 0.100. "Fewer mistakes" lowers the threshold. "More
  responsive" raises it to 0.12, which would accept that confusion.
- The first version (MFCC features + DTW) failed every noisy case. It was
  replaced, and its numbers are kept in the journal.

### Browser checks (headless Chrome, synthetic voice as the microphone)
1. **Enrollment in Settings.** 3 samples were captured through the real
   AudioWorklet and ONNX wasm path. The model was saved (3×8 embeddings, no
   audio), and the self-test reported "Heard it".
2. **Wake by phrase.** The trader taps Sleep, and the status shows
   wake-phrase-only. A different variant of the phrase (faster, lower pitch,
   more noise) woke Muyiwa after 5.3 s, when the phrase first occurred. The
   chime played, the state went to waking, then listening.
3. **No false wake.** 25 s of looped "hey Mama Tunde / good morning, how much
   is rice / hey Muyideen" kept Muyiwa asleep.
4. **Automatic sleep.** With a 2 min timer and a quiet microphone, Muyiwa slept
   at 120.0 s, and the status said "Microphone off" (no phrase set up).

## 4. Headsets and devices
- Settings has a microphone and a speaker list. The choices are saved on this
  browser only and never synced, because device ids mean nothing elsewhere.
- The recording session, the wake listener and spoken replies use the chosen
  devices. Replies use `setSinkId` where the browser supports it. Elsewhere
  Settings says the system default is used.
- If the chosen device is unplugged, the default is used and a notice appears.
  Plugging it back in restores it.
- None of this was tested with physical devices: the headless browser has only
  fake ones.

## 5. Typing while Muyiwa is busy
- Messages typed during a request are queued: up to 3, shown dashed as
  "Waiting — sends after the current request".
- They are sent one at a time, in order. A queued "yes" is still checked like
  any typed "yes".

## 6. Data and migrations
- **Migration 11** (`20261217002000_live_sleep_settings.sql`) adds two columns
  to `user_preferences`, with check constraints and a column-level update grant:
  - `sleep_after`: 2, 5, 10, 15 or never;
  - `wake_sensitivity`: strict, balanced or relaxed.
- 9 new pgTAP tests. If the migration isn't applied yet, the app keeps these two
  settings on the device and syncs the rest.

## 7. Not done (on purpose)
- Barge-in while Muyiwa is speaking. The echo risk is unchanged, and tapping
  still stops him.
- Capturing the request spoken in the same breath as the wake phrase.
- An analytics dashboard.
- Testing on real devices, headsets and voices.
