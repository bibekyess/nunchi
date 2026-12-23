# Omni plan: an assistant that hears, sees and speaks

Status: proposed 2026-12-23. Tracking issue: #7.

## Goal

Today nunchi captions a meeting. This plan makes it help you take part in one: catch up, ask,
reply in Korean, read a whiteboard, hear the translation. In-person meetings come first
(usually a phone on the table), then video calls (tab audio on a laptop).

## Model: Liquid LFM3-Omni-2B

Chosen over LFM3-Audio-2B because it also sees images. One model of about 2.2B parameters
takes text, images, audio and video, and answers in text or 24 kHz speech.

| What we checked (December 2026)                 | Result                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| Korean                                          | Text, speech input and speech output are all on the supported list         |
| Nepali                                          | Not supported in any mode                                                  |
| Context                                         | 32K tokens                                                                 |
| Speech translation                              | One clip at a time, text output. "To or from English generally works best" |
| Speaker labels                                  | None documented                                                            |
| Licence                                         | LFM Open License v1.0: free commercial use below $10M annual revenue       |
| Size (GGUF Q4_K_M, projector Q4 to Q8)          | 1.4 to 1.6 GB                                                              |
| Size (ONNX for WebGPU, text answers from audio) | About 1.9 GB; 2.4 GB with speech output; more with vision                  |

**Known weak spots.** Kakao's benchmark (a competitor's, so verify it) gives LFM3-Omni a 27%
character error rate on conversational Korean (KsponSpeech) against 7% for Kanana-2-o, and 40
against 93 on reading Korean text in images (KoOCRBench). Liquid reports a 6.7% average error
rate on FLEURS, which is read speech in nine languages. No Korean ↔ English translation scores
were found.

## Decisions

1. **Omni sits beside the captions, never in their path.** Whisper keeps writing the
   transcript and Qwen keeps translating it. If the assistant is slow, wrong or off, the
   meeting is still captioned. Omni replaces either one only by winning the comparison in #8.
2. **The assistant reads the transcript, not raw meeting audio.** That avoids the weak Korean
   recognition. Audio goes to the model only for a question you speak yourself.
3. **Server first, laptop second, browser last.** Phones can't safely hold the model in a
   browser tab (see `ENGINES-PLAN.md`), and phones are the in-person case.
4. **llama.cpp serves it** (`llama serve`, b11960 or newer). It takes text, images and audio on
   `/v1/chat/completions` and returns speech from `/tts`. vLLM skips the speech output head.
5. **The model is replaceable.** The code knows "an OpenAI-compatible multimodal server", not
   Liquid. With no omni server set up, text features fall back to the existing LLM.
6. **Nepali sessions use the LLM** for the assistant, and no spoken replies.
7. **Nothing new is stored.** Photos, slides and spoken questions stay in memory and are
   dropped after the answer. Text answers are saved with the session, like the summary.

## Architecture

```
mic / tab audio ─► VAD ─► Whisper ─► Qwen ─► transcript          (unchanged)
                                                 │
question (typed or spoken) ─────────────┐        ▼
photo / shared slide ───────────────────┴─► assistant task ─► answer, reply options, notes
                                                 │
                                                 └─► voice task ─► spoken Korean or English
```

Two new engine tasks, `assistant` and `voice`, join `speech`, `translate` and `summary`. Both
get Server and Custom engines, so each step also works against a model on the user's laptop.

| Mode        | How it runs                                            | When                                      |
| ----------- | ------------------------------------------------------ | ----------------------------------------- |
| Server      | `/api/assistant` and `/api/speak` call the omni server | Steps 1 to 6                              |
| Custom      | The browser calls `llama serve` on `localhost`         | Same steps, no extra work beyond settings |
| This device | WebGPU in a Web Worker                                 | Steps 7 and 8, laptops only               |

## Steps

Each step ships on its own. As in `ENGINES-PLAN.md`: confirm the exact files before editing,
one conventional commit per item, tests with every change, and `DECISIONS.md` updated.

### Step 0: Prove it on real Korean (#8)

Can run alongside step 1. Needs the GPU server and about 10 minutes of real meeting audio.

- `scripts/eval-omni.mjs`: runs the same inputs through LFM3-Omni and today's models and writes
  a side-by-side report. Recordings and outputs stay out of git.
- Compare: Korean transcription (character error rate against Whisper), 20 questions about a
  transcript (against Qwen), 10 photos of Korean slides or whiteboards, 10 spoken Korean
  sentences rated by a Korean speaker, and time to first word and to first sound.

Proposed bars:

| Use               | Bar                                          | If it misses                                              |
| ----------------- | -------------------------------------------- | --------------------------------------------------------- |
| Assistant answers | At least 16 of 20 correct, no invented facts | Text answers stay on Qwen; omni does images and voice     |
| Korean slides     | Main point right on at least 8 of 10         | Step 4 waits for a better model or a separate text reader |
| Korean voice      | At least 8 of 10 clear and natural           | Use the device's own Korean voice                         |
| Replacing Whisper | Within 2 points of its error rate            | Keep Whisper (expected)                                   |

### Step 1: Assistant task (#9)

Plumbing only; no visible change apart from a new row in Processing.

| Where                                                                       | What                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `lib/engines/ids.ts`, `types.ts`, `registry.ts`, `server.ts`, `endpoint.ts` | The `assistant` task: a request kind (`catch_up`, `ask`, `reply`), transcript lines, and optional image or audio; streams text |
| `lib/core/models.ts`, `openai-compatible.ts`                                | Message content may be text or a list of text, image and audio parts                                                           |
| new `lib/core/assistant.ts`, `lib/prompts/assistant.ts`                     | Builds the prompt, fits the transcript in the context window, parses line references                                           |
| new `app/api/assistant/route.ts`, `lib/api/contract.ts`                     | Thin route, following `summarize`                                                                                              |
| `lib/server/env.ts`, `.env.example`, health route                           | `OMNI_BASE_URL`, `OMNI_MODEL`, `OMNI_API_KEY`; the LLM is used when unset                                                      |
| `lib/settings/engine-settings.ts`, Processing dialog                        | Assistant row and endpoint; settings saved by older versions still load                                                        |
| `scripts/mock-upstreams.mjs`                                                | Canned omni replies                                                                                                            |

Long meetings don't fit in 32K tokens. The prompt takes the newest lines in full, and older
ones as part summaries, reusing the chunking in `lib/core/summarize.ts`. Transcript text is
passed as data, so words spoken in the meeting can't act as instructions.

### Step 2: Catch me up and Ask (#10)

A third tab, **Assistant**, beside Transcript and Summary.

- **Catch me up:** the last 5 minutes, or everything since you last looked. Questions put to
  you come first.
- **Ask:** type a question; the answer streams and links to the lines it came from. Tapping a
  link scrolls the transcript there. A reference to a line that doesn't exist is dropped.
- When the transcript doesn't say, the answer says so.
- Questions and answers are saved with the session (a new Dexie version).

### Step 3: Help me reply (#11)

- Type what you want to say in English. Get up to three Korean options from polite to very
  formal, each with a back-translation, using the last lines and the glossary.
- **Speak** plays one aloud; **Show** fills the screen with large text to hold up.
- New `voice` task: LFM3 speech through `/api/speak`, or the device's own voice
  (`speechSynthesis`) when no omni server is set up.
- Listening pauses during playback, and resumes afterwards only if it was on, so nunchi doesn't
  transcribe itself.

### Step 4: See (#12)

- **In person:** take or choose a photo of a whiteboard or handout.
- **Video call:** a "Capture slide" button. `lib/audio/sources.ts` stops the shared tab's video
  track today; keep it and grab one frame when asked.
- Shows what the image says in your language, offers its names and terms for the glossary
  (added only when you confirm), and accepts follow-up questions about it.
- Images are resized in the browser before upload.

### Step 5: Ask by voice (#13)

- Hold a button and ask aloud in English. The recording goes straight to the omni model with
  the transcript as context, and you see what it answered as text.
- The question is kept out of the meeting transcript.

### Step 6: Nunchi mode (#14)

- Off by default. After a line, a short note may appear: "You were just asked a question" or
  "'검토해 보겠습니다' can be a soft no."
- Runs on the transcript, in batches, and stays silent unless confident.
- Notes are worded as possibilities. They never state what a person feels.
- Bar before it ships: on a real 10-minute recording, at least 8 of 10 notes useful and no more
  than one note a minute.

### Step 7: Spoken interpreter (#15)

- Reads each finished translation aloud, in order, dropping behind-schedule lines rather than
  drifting. Offered with headphones only.
- Uses the `voice` task from step 3, so it adds a queue and a switch, not a model.

### Step 8: In the browser with WebGPU (#16)

Amends Phase 3 of `ENGINES-PLAN.md`: LFM3-Omni joins the 3.0 test build, against
whisper-large-v3-turbo plus a small translator.

- A hidden test page, then the engine only if it passes the existing gate: median 3 s or less
  from end of speech to start of translation, and acceptable Korean.
- Two routes: Liquid's ONNX files with `onnxruntime-web/webgpu` (documented), or the runtime
  inside Liquid's WebGPU demo (no licence found on it; ask before using).
- Until then, `llama serve` with Custom mode is the way to keep everything on a laptop.

### Speaker labels (#17)

LFM3 doesn't offer them, so they need a separate model. Research only: try speaker separation on
a real recording from one phone on a table before planning any UI.

## Order

```
Step 0 (evaluate) ──────────────┬─► Step 4 (see) ─► Step 5 (ask by voice)
                                │
Step 1 (task) ─► Step 2 (ask) ──┼─► Step 3 (reply + voice) ─► Step 7 (interpreter)
                                │
                                └─► Step 6 (nunchi mode)
Step 8 (WebGPU) and speaker labels: independent, after step 2
```

Steps 1 and 2 don't depend on the evaluation, because they also work with the current LLM.

## Risks

| Risk                            | What we do                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| Weak Korean from LFM3           | Whisper and Qwen stay; step 0 measures it; LFM3 can be fine-tuned, or the model swapped |
| Made-up answers                 | Links to source lines; "not in the transcript" is an allowed answer                     |
| A wrong Korean reply said aloud | Back-translation before Speak; nothing plays without a tap                              |
| One GPU for everything          | Assistant calls are limited in number and yield to captions                             |
| Photos of confidential material | Never stored; the UI says where the image is processed                                  |

## Running LFM3-Omni

On the GPU server, behind the same private network as the other models:

```bash
llama serve -hf LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M --reasoning off --temp 0 --port 8080
```

On a laptop, run the same command, then set the Assistant task to Custom with
`http://localhost:8080/v1` (after step 1).

## Sources

- [LFM3-Omni-2B](https://huggingface.co/LiquidAI/LFM3-Omni-2B),
  [GGUF](https://huggingface.co/LiquidAI/LFM3-Omni-2B-GGUF),
  [ONNX](https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX),
  [WebGPU demo](https://huggingface.co/spaces/LiquidAI/LFM3-Omni-2B-WebGPU)
- [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- [Kanana-2-o-1.3b](https://huggingface.co/kakaocorp/kanana-2-o-1.3b), for the comparison scores
