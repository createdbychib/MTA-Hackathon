# Real voice samples for the Muyiwa evaluation

Scripted test sentences prove that MTA's own code handles a correct interpretation.
They prove nothing about how well Gemini hears real Nigerian English, Pidgin and
Yoruba. This folder is for that: real recordings, sent one at a time to Gemini in
exactly the way the app sends them (one audio request per recording).

## Recording

1. Record short clips (2–15 s) on a phone, ideally in a real shop or market with
   normal background noise. Any of webm, ogg, m4a, mp3 or wav works.
2. Get consent from anyone you record. Do not use real customers' names or real
   debts — invent them (e.g. "Mama Tunde", "Iya Bisi").
3. Cover: English, Pidgin, Yoruba and mixed speech; sales, expenses, repayments;
   navigation ("open my customers"); confirmations ("yes, save it", "bẹ́ẹ̀ni, fi
   pamọ́") and cancellations; amounts said different ways ("50k", "fifty thousand",
   "egberun marundinlaadorun").
4. Ask a fluent speaker to write the expected result for each clip.

## Manifest

Copy `manifest.example.json` to `manifest.json` and list each file with what a
correct interpretation is (same fields as `tests/muyiwa/fixtures.ts`). For a
confirmation clip, add the `pending` card the speaker is answering.

## Run

```
GEMINI_API_KEY=... GEMINI_MODEL=gemini-3.1-flash-lite npm run eval:muyiwa -- --audio samples/manifest.json
```

Each line shows PASS/FAIL, what Gemini heard (`heard:`), the audio tokens used
(about 32 per second), and any field that differs. Recordings stay on your
machine except for the one request each makes to Gemini.

`*.webm`, `*.ogg`, `*.m4a`, `*.mp3`, `*.wav` and `manifest.json` in this folder are git-ignored.
