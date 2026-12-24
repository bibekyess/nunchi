# Omni plan: a private on-device mode

Status: updated 2026-12-24, replaces the server-first version of 2026-12-23. Nothing is built yet.
Tracking issue: #7. **Continuing on another computer? Start at [Start here](#start-here).**

## Goal

One switch, **On-device**, on a laptop. When it's on, everything runs in the browser on the
laptop's own GPU, no audio or text leaves the machine, and new features appear: catch up, ask,
reply in Korean, read slides. When it's off, nunchi is exactly what it is today.

## What was decided

| Topic                   | Decision                                                                 |
| ----------------------- | ------------------------------------------------------------------------ |
| Captions                | Cohere Transcribe 2 Nano, in the browser on WebGPU. No GPU server        |
| Translation             | Hy-MT3 1.8B, in the browser on WebGPU                                    |
| Summary, assistant      | A general model such as LFM3-1.7B, loaded only when used. Not built yet  |
| Images and Korean voice | Open: they need LFM3-Omni, which has no fast engine we may use yet       |
| Switch off              | No change at all: Whisper and Qwen on Server or Custom, no new features  |
| Switch on               | All tasks run on the device. The new features exist only here            |
| Not used                | Whisper and LFM3-Omni for captions: see the step 0 results               |
| Devices                 | Laptops and desktops. The switch isn't shown in phone or tablet browsers |
| Languages when on       | Korean and English. Nepali stays available with the switch off           |
| Privacy                 | Never falls back to a server. If something can't run, it says so         |

## Start here

What to do next, on a laptop with a GPU and a current Chrome or Edge:

1. Open the hidden page `/lab/omni` ([step 0](#step-0-prove-it-on-a-real-laptop-8)) and load the models
   (about 1.4 GB).
2. Play a real Korean meeting recording through it and fill in the rest of the step 0 table.
3. If it passes, continue with step 1. If not, see "If it fails" in step 0.

**Promising, not yet passed:** on a laptop with built-in Intel Arc graphics, Nano captions plus Hy-MT3
translation meet the speed bar on short clips. Some translations are wrong, and real meeting audio is
untested.

## What was measured (2026-12-23)

llama.cpp v0.8.0 on 4 CPU cores, no GPU, with `LFM3-Omni-2B-Q4_K_M.gguf` and
`mmproj-LFM3-Omni-2B-Q8_0.gguf`. Speech: 20 clips from the FLEURS Korean dev set, 11 s on
average. This is read-aloud speech; real meetings will probably be harder. Error rate is per character,
ignoring spaces and punctuation.

| Test                                      | LFM3-Omni                    | Whisper large-v3-turbo (q5_0) |
| ----------------------------------------- | ---------------------------- | ----------------------------- |
| Korean captions, clean                    | 13.9% errors, 3.3 s per clip | 3.8% errors, 24.7 s per clip  |
| Korean captions, simulated noise and echo | 21.7% errors                 | Not measured                  |

The two times aren't a fair race: the Whisper build wasn't tuned for that CPU.

| Test                                       | Result                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------- |
| Korean speech straight to English text     | Unusable: unrelated sentences on 20 of 20                                           |
| Translating correct Korean text to English | Mostly good                                                                         |
| LFM3 captions, then translating that text  | Works, but caption errors carry over                                                |
| Questions about a 7-line Korean transcript | 5 of 5 sensible, with line numbers; said so when the answer wasn't there            |
| Reading a clean generated Korean slide     | Text exact. Translating it had errors ("3 PM Friday" became "3 hours after Friday") |
| English to polite Korean, one sentence     | Mixed. Some good, some wrong                                                        |
| Three Korean options in one request        | Failed: it answered in English                                                      |
| Speaking Korean                            | 3.5 s of speech in 3.7 s. Nobody has judged how natural it sounds                   |

Three rules follow:

1. **Always transcribe, then translate the text.** Never ask for speech translation directly.
2. **One small request at a time.** Ask for each reply option separately.
3. **Use the most accurate captions that are fast enough,** because every other feature reads them.
   That is now Cohere Transcribe 2 Nano: see step 0.

Prompts that worked:

| Task              | System prompt                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Transcribe        | `Perform ASR in Korean.`                                                                                                       |
| Korean to English | `Translate the following Korean text into English.`                                                                            |
| English to Korean | `Translate the following English text into Korean. Use polite business Korean (존댓말, 합니다체).`                             |
| Questions         | Role, "using only the transcript", "cite line numbers like [3]", "if the transcript does not say, say so", then numbered lines |

Use temperature 0 and turn reasoning off.

## Runtime

Chosen on 2026-12-24, after timing each option on the step 0 laptop:

| Job                | Model                                | Engine                          | Licence                      |
| ------------------ | ------------------------------------ | ------------------------------- | ---------------------------- |
| Captions           | Cohere Transcribe 2 Nano, 4-bit ONNX | onnxruntime-web on WebGPU       | Apache-2.0 model, MIT engine |
| Translation        | Hy-MT3 1.8B, q4f16 ONNX              | transformers.js 4.3.2 on WebGPU | Apache-2.0 both              |
| Summary, assistant | LFM3-1.7B, q4f16 ONNX (likely)       | transformers.js 4.3.2 on WebGPU | LFM model, Apache-2.0 engine |

The options below were considered for LFM3-Omni. Liquid's demo engine runs it well but still has no
licence, so nunchi can't use it. wllama is the way to run images and speech until that changes, and it
is slow on this laptop.

### Options for LFM3-Omni

| Option                                                                                         | Licence                | Images | Verdict                                                                                                                            |
| ---------------------------------------------------------------------------------------------- | ---------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| [wllama](https://github.com/ngxson/wllama) 4.1.0                                               | MIT                    | Yes    | For images and speech. llama.cpp in the browser with WebGPU, the same engine and files as the tests above. Its docs name LFM3-Omni |
| Library inside Liquid's demo                                                                   | None found             | No     | Good reference only. Ask Liquid before using any of it                                                                             |
| [LFM3-Omni ONNX files](https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX) with onnxruntime-web | MIT runtime, LFM model | Yes    | Fallback. We'd write audio features, decoding and speech output ourselves                                                          |
| transformers.js 4.3.2                                                                          | Apache-2.0             | n/a    | No LFM3-Omni, but it runs LFM3-1.7B (text). **Chosen for text**                                                                    |

wllama's documented calls:

```js
const wllama = new Wllama({ default: '/wllama/wllama.wasm' });
await wllama.loadModelFromUrl({ url, mmprojUrl }, { n_ctx: 8192 });
await wllama.createTranscription({ file: wavBytes, language: 'ko' });
await wllama.createChatCompletion({ messages, temperature: 0, stream: true });
await wllama.createSpeech({ input: text, language: 'ko', voice: 'female' }); // WAV
```

Notes for whoever builds it:

- Multi-threading needs `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers,
  which nunchi doesn't send. Test without them first. They'd affect the switched-off mode too, so
  add them only if the speed needs it.
- A private browser window ran out of storage for the 1.6 GB of files. Check
  `navigator.storage.estimate()` first, ask for `persist()`, and explain the problem clearly.
- The WASM file is about 10 MB. Serve it from our own origin, as `scripts/copy-vad-assets.mjs` does.
- The current security policy allows WASM and `blob:` workers. wllama's script loaded under a copy of it.
- vad-web and transformers.js use different onnxruntime-web versions; keep their files apart.

### Download sizes

| Setup                    | Files                              | Size   |
| ------------------------ | ---------------------------------- | ------ |
| Captions                 | Nano encoder 233 MB, decoder 58 MB | 0.3 GB |
| Captions and translation | Plus Hy-MT3 1.8B q4f16, 1.08 GB    | 1.4 GB |
| Everything               | Plus LFM3-1.7B q4f16, 1.09 GB      | 2.5 GB |

Files come from Hugging Face once, then stay in the browser. Hugging Face sees that a download
happened, but never any meeting content. `NEXT_PUBLIC_MODEL_BASE_URL` can point to a self-hosted copy.

## Design

```
             switch off (today)                      switch on (laptop only)
mic / tab ─► VAD ─► Server or Custom ─► transcript   mic / tab ─► VAD ─► GPU queue ─► transcript
                                                                            │
                                                      1. captions   Nano
                                                      2. translate  Hy-MT3, from the text
                                                      3. assistant  LFM3
                                                      4. speech     LFM3
```

- **The switch is stored on its own,** not by rewriting the per-task choices. Switching off
  restores the earlier Server or Custom setup exactly.
- **One GPU queue** runs one job at a time, in the order shown. A caption never waits behind a
  second assistant request, and a long answer can be cancelled.
- **Switching is blocked while listening.** A session records which engines it used, as today.
- **`device` leaves the per-task choices** in Processing ("Coming soon" today) and becomes this
  switch.
- **Models load in Web Workers,** only after the switch is turned on. With it off, no model code
  or files are fetched.

Showing the switch:

| Situation                                            | What the user sees                                              |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| Phone or tablet, including iPads that look like Macs | Nothing                                                         |
| Laptop without usable WebGPU, memory or storage      | Switch disabled, with the reason                                |
| Supported laptop                                     | Switch, download size, progress, and a way to delete the models |

A saved "on" that no longer works (another browser, deleted files) stops with a clear message. It
never sends work to a server.

## Steps

Each step ships on its own. As in `ENGINES-PLAN.md`: confirm the exact files first, one
conventional commit per item, tests with every change, `DECISIONS.md` updated.

### Step 0: Prove it on a real laptop (#8)

A hidden page, `/lab/omni`, that isn't linked anywhere and does nothing until opened. It loads
both models, listens to the mic or plays a recording through the same speech detector, and shows timings.

Use at least 10 minutes of real Korean meeting audio that everyone agreed to record. Keep it out
of git.

| Check                                                | Bar                                  | Result                                                                            |
| ---------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Laptop, GPU, browser                                 |                                      | Core Ultra 7 155H, built-in Intel Arc (xe-lpg), 32 GB RAM, Windows 11, Chrome 159 |
| Models load and answer on WebGPU                     | Works                                | Pass                                                                              |
| Both models loaded together                          | No crash in 30 minutes               | Loaded together in the lab page. 30 minutes not tested                            |
| End of speech to start of translation, median        | 3 s or less                          | **Pass on read-aloud clips:** 1.4 s, plus the 0.6 s pause that ends a line        |
| Nano captions, real meeting                          | Good enough to follow                | Not tested                                                                        |
| LFM3 captions, same audio                            | Recorded for comparison              | Read-aloud clips: about 19% errors, against 9% for Nano                           |
| Assistant, 20 questions                              | 16 or more correct, nothing invented | Not tested                                                                        |
| Korean voice, 10 sentences rated by a Korean speaker | 8 or more clear                      | Not tested                                                                        |
| Heat and battery after 30 minutes                    | Usable                               | Not tested                                                                        |

**Result, 2026-12-24: promising, not yet passed.** This replaces the no-go recorded earlier the same day.
All of it is short FLEURS clips (read-aloud Korean), not a real meeting.

| Median                                          | Laptop slowed down | After switching to performance mode |
| ----------------------------------------------- | ------------------ | ----------------------------------- |
| Nano, first caption word                        | 3.4 s              | 0.56 s                              |
| Nano, full caption                              | 9.9 s              | 2.4 s                               |
| LFM3-Omni doing both jobs, start of translation | 8.4 s              | 5.5 s                               |
| Nano, then LFM3-Omni, start of translation      | Not tested         | 3.2 s                               |
| **Nano, then LFM3-1.7B, in `/lab/omni`**        | Not tested         | **1.4 s** (finished in 2.3 s)       |

- **The first runs weren't fair.** The laptop's firmware was holding the CPU at 1 to 2 GHz. The later
  runs were in performance mode and on battery, still partly limited. Which of the two helped is unknown.
- **So speed varies about 4 times on one laptop.** The app has to measure it and say when it's too slow.
- **The pause counts too.** A line ends after 0.6 s of silence (0.8 s with the Cohere server change), so
  add that to the times above.
- **Long lines are the slow ones.** Clips of 12 s or less started translating in 1.8 to 3.0 s; the two of
  23 to 25 s took 4.5 to 5.2 s.
- **Those LFM3-Omni times used Liquid's demo engine,** which we can't use. Tested alone, LFM3-1.7B on
  transformers.js started translating in 0.3 s (median, 8 clips), against 1.6 s for LFM3-Omni on wllama.
  It got a number wrong ("2 million years" became "two hundred thousand").
- **In the lab page:** 8 Korean clips played as one recording became 11 lines of 2 to 12 s. Translation
  started in 0.9 to 2.7 s and no line waited for another. These lines are shorter than the 12 clips above,
  so the two medians aren't a like-for-like comparison.
- **Translation quality is now the main risk.** One of those 11 lines came out with the opposite meaning
  ("mostly did not attend" became "largely attended"), and in a separate test 30 million won became 33 million.
- **The small model needs a short prompt.** The server's prompt made it repeat the Korean on 2 of 6 lines.
  It also adds notes after some translations, so the lab keeps only the first line.
- **Caption errors,** same 8 clips: about 9% for Nano, 19% for LFM3-Omni. The 4-bit Nano encoder was as
  accurate as the 8-bit one.
- **Slower and dropped:** Nano on wllama, and Nano with its decoder on the CPU.
- **NPU:** the laptop has one, but Chrome doesn't offer it to web pages (no WebNN).

**Nano against the full Transcribe 2 (2B, 4-bit, 1.47 GB), in the lab with language detection on:**

| Same recording for both                               | Nano  | Full  |
| ----------------------------------------------------- | ----- | ----- |
| 8 Korean clips, caption errors                        | 5.8%  | 5.3%  |
| Translation starts, median                            | 0.9 s | 1.8 s |
| Translation starts, slowest line                      | 1.6 s | 3.8 s |
| 5 of those clips cut into short lines, caption errors | 25.2% | 21.4% |
| Translation starts, median                            | 0.6 s | 1.2 s |

- **The bigger model helps a little; line length matters far more.** The short lines were cut by hand every
  2 to 3 s, so they're harsher than real speech, and some words were lost by the speech detector rather than
  the model. Try a longer pause before a line ends: there is time to spare.
- **First try with a real voice** (22 short lines, Nano): fast, English captions good, Korean captions weak,
  and 9 translations came with notes or were replaced by them. That led to the comparison below.
- Cohere's own Korean scores are close too: 2.28% for the full model, 2.67% for Nano, 2.68% for Whisper turbo.

**Hy-MT3 replaces LFM3-1.7B for translation.** 36 typed lines (22 Korean, 14 English), many chosen because
LFM3 had got them wrong, so the set is hard on LFM3:

|                                    | LFM3-1.7B | Hy-MT3 1.8B |
| ---------------------------------- | --------- | ----------- |
| Lines with added notes or comments | 10        | 0           |
| First words, median                | 0.23 s    | 0.45 s      |
| Whole translation, median          | 0.95 s    | 1.45 s      |
| Slowest line                       | 10.6 s    | 2.9 s       |

- **Large amounts spelled out in Korean go wrong in both** (이억 오천만 became "40 million"). Written as digits, 9 of
  9 were right, so `korean-numbers.ts` converts them before translating.
- **Hy-MT3 changed the day of the week on 3 lines** that had a day and a time. `weekdays.ts` puts it back, or
  asks the reader to check when it can't be sure.
- **Asking for polite business Korean** made all 14 English lines polite.
- With those fixes in the lab, 9 Korean and 4 English sentences spoken by the Windows voices all kept their
  meaning. Translation started in 0.7 to 0.8 s (medians). A computer voice is easier than a real meeting.
- Licence: Hy-MT3 is Apache-2.0. The older HY-MT1.5 can't be used in South Korea; don't swap it in.

**If it fails:** too slow, end lines sooner and translate each finished sentence before the line ends.
Captions still poor on real audio, stop here and keep today's app; the rest depends on them.

### Step 1: The On-device switch (#9)

Captions and translation, fully on the device.

| Where                                             | What                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| new `lib/device/support.ts`                       | Laptop or phone, WebGPU, memory and storage checks                |
| new `lib/device/cohere.ts`, `lfm.ts`, `worker.ts` | The two runtimes behind one small interface                       |
| new `lib/device/scheduler.ts`                     | The GPU queue, with priorities and cancelling                     |
| new `lib/device/models.ts`                        | Download, progress, storage, delete; file versions pinned         |
| new `lib/engines/device.ts`, `registry.ts`        | The `device` provider replaces the "coming soon" one              |
| `lib/engines/types.ts`                            | Statuses for "needs download" and "downloading"                   |
| `lib/settings/engine-settings.ts`                 | `onDevice` and the caption model; older saved settings still load |
| Processing dialog, home page                      | The switch; Server and Custom controls hidden while it's on       |
| Language menu                                     | Korean and English only while it's on                             |

- Nano can detect the language but doesn't say which it heard, so read it off the text as the Cohere
  server change does. Clips under 1.5 s are its weak spot.
- Live drafts re-transcribe about once a second. Off by default on the device until measured.
- A general model such as LFM3 writes the Summary, in smaller parts than the server uses.

**Done when** a 10-minute Korean session runs with the network disconnected after setup, and an
automated test shows no request to `/api/*` or a custom endpoint while the switch is on. The
existing tests pass unchanged with it off.

### Step 2: Assistant: Catch me up and Ask (#10)

- A third tab, shown only when the switch is on.
- **Catch me up:** the last 5 minutes, or since you last looked. Questions put to you come first.
- **Ask:** type a question; the answer links to transcript lines. Links to lines that don't exist
  are dropped.
- Long meetings: newest lines in full, older ones summarized, to fit an 8K-token window. Raise it if
  the laptop has room (the model allows 32K).
- Transcript text is passed as data, so words spoken in a meeting can't act as instructions.
- Answers are saved with the session, on this device.

### Step 3: Help me reply (#11)

- Type in English, get a polite Korean version. "More formal" and "simpler" are separate requests.
- Every option shows a back-translation, because the model gets some wrong.
- **Show** fills the screen with large text. **Speak** plays it, and pauses listening meanwhile.
- Speech from LFM3; the laptop's own Korean voice is the alternative if it sounds better.

### Step 4: Read slides and photos (#12)

- **Video call:** capture the shared slide. `lib/audio/sources.ts` stops the shared video track
  today; keep it only while the switch is on.
- **In person:** choose or paste a photo.
- Read the Korean text first, then translate it line by line; translating straight from the image
  got details wrong. Always show the original beside the translation.
- Offer names and terms for the glossary. Images are never stored.

### Step 5: Ask by voice (#13)

- Hold a button and ask in English. The question is transcribed, shown, then answered like a typed
  one.
- It stays out of the meeting transcript, and the recording is dropped.

### Step 6: Nunchi mode (#14)

- Off by default. Short notes such as "You were just asked a question" or "'검토해 보겠습니다' can
  be a soft no."
- Lowest priority in the GPU queue. Worded as possibilities; never says what a person feels.
- Ships only if at least 8 of 10 notes on a real recording are useful, at most one a minute.

### Step 7: Spoken interpreter (#15)

- Reads each finished translation aloud, headphones only, skipping lines when it falls behind.
- Depends on speed: captions, translation and speech all share one GPU.

### Step 8: Open without a network (#16)

- A service worker keeps the app itself available offline, so on-device mode starts with no
  network at all. Must not serve an old version after a deploy.

### Speaker labels (#17)

LFM3 doesn't offer them. Research a small extra model that runs in the browser; no UI yet.

## Order

```
Step 0 ─► Step 1 ─► Step 2 ─┬─► Step 3 ─► Step 7
                            ├─► Step 4
                            ├─► Step 5
                            └─► Step 6
Step 8 any time after step 1. Speaker labels any time.
```

## Risks

| Risk                                         | What we do                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Too slow or hot with two models              | Step 0 measures it; LFM3-only setup; drafts off                                          |
| Real meetings are harder than the test clips | Step 0 uses real audio before anything is built                                          |
| Wrong Korean said aloud                      | Back-translation first; nothing plays without a tap                                      |
| Browser deletes the models                   | Ask for persistent storage; offer to download again                                      |
| Licences                                     | LFM Open License v1.0: free commercial use below $10M annual revenue. Include its notice |

## Repeating the measurements

```bash
llama serve -hf LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M --reasoning off --temp 0 --port 8080
```

Send audio to `/v1/chat/completions` as an `input_audio` part, images as `image_url`, and text to
`/tts` for speech. This is only for testing; the app doesn't use it.

## Sources

- [LFM3-Omni-2B](https://huggingface.co/LiquidAI/LFM3-Omni-2B) and its
  [GGUF files](https://huggingface.co/LiquidAI/LFM3-Omni-2B-GGUF)
- [wllama](https://github.com/ngxson/wllama)
- Cohere Transcribe 2 Nano: [model](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano),
  [encoder](https://huggingface.co/kaptionai/cohere-transcribe-2-nano-web) and
  [decoder](https://huggingface.co/danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU) for the browser
- [LFM3-1.7B for the browser](https://huggingface.co/onnx-community/LFM3-1.7B-ONNX)
- [FLEURS](https://huggingface.co/datasets/google/fleurs)
