# Wake phrase: real-world evaluation protocol

**Status: no real-world validation has been done.** The wake phrase has only been exercised with synthetic speech (`npm run eval:wake`) and unit tests. Nothing in this repository claims a miss rate or a false-wake rate for real voices, microphones or markets. This document is how to get those numbers.

## What is being evaluated
1. **Wake phrase alone** ("Hey Muyiwa", or the trader's own name for the assistant): does Muyiwa wake?
2. **Phrase + request in one breath** ("Hey Muyiwa, how much did I sell today?"): does it wake **and** is the request answered correctly, without saying the phrase twice?
3. **False wakes**: speech that is not the phrase (conversation, radio, similar names such as "Muyiwa" in a sentence about someone else, "Hey Moses", "Hey Mayowa").

## Privacy of the test itself
Nothing is recorded by the app. Testers write results by hand. If you also record audio for your own analysis, get consent and keep it out of the repository.

## Minimum before saying anything about reliability
`npm run eval:wake-field -- results.csv` refuses to report a verdict unless the sheet has:
- ≥ 30 wake-phrase attempts and ≥ 30 phrase-plus-request attempts;
- ≥ 10 hours of audio that is **not** the phrase (real conversation, TV/radio, market noise);
- ≥ 3 different speakers (at least one woman and one man; ideally different accents: Yoruba-, Igbo-, Hausa-influenced English, Pidgin);
- ≥ 2 device/browser combinations (for example an Android phone with Chrome and a laptop with Chrome; add Safari on iPhone if it will be used).

## Procedure (one session, ~45 minutes per speaker per device)
1. Clear site data, sign in, enrol the phrase (the normal 3–5 recordings). Note the device, browser, microphone (built-in / wired / Bluetooth) and room.
2. Start Live Mode, let Muyiwa sleep (status says "listening for your wake phrase on this device only").
3. **Positive trials (wake phrase alone).** 10 times in each environment: quiet room, normal indoor noise, noisy (generator, market recording played at a realistic level), at 0.5 m, 2 m and 4 m. Wait for the chime between attempts. One row each: `kind=positive`, `woke=yes/no`.
4. **Request trials.** 10 times: say "Hey Muyiwa, <a real request>" in one breath, then 10 times with a short pause. Use the same requests across speakers, in English, Pidgin and Yoruba. One row each: `kind=request`, `woke`, and `request_correct=yes/no` (did the answer match what you asked, e.g. the right period).
5. **Negative audio.** Let it sleep for a measured time while: normal conversation, TV or radio, music, other people. Count wakes. One row per block: `kind=negative`, `minutes=<length>`, `woke=yes` if it woke at least once (use one row per false wake and one `woke=no` row for the remaining minutes).
6. **Similar names.** Say 10 near-misses ("Hey Mayowa", "Hey Moses", "Muyiwa is here"). `kind=similar_name`, `woke=yes` for a false accept.
7. Repeat for each speaker and each device.

## Sheet format
```
device,browser,environment,speaker,kind,woke,minutes,request_correct
Pixel 7,Chrome,quiet,ada,positive,yes,,
Pixel 7,Chrome,quiet,ada,request,yes,,yes
Pixel 7,Chrome,market,ada,negative,no,40,
```
Run: `npm run eval:wake-field -- results.csv` → miss rate and false accepts per hour with 95 % intervals (zero false wakes is reported as an upper bound, never as "zero").

## Tuning
The wake sensitivity setting (strict, balanced, relaxed) scales the acceptance threshold. Run the protocol at each setting you intend to offer and publish the table; do not pick a default from a single speaker.

## Memory and privacy of the request capture
While Muyiwa sleeps, the microphone is analysed on the device. The utterance in progress is held in memory (at most 20 s) and dropped when it ends, unless the wake phrase matched in it and a request followed it: then that one utterance is sent as the trader's voice request. Nothing is stored. If only the phrase was said, nothing is sent.
