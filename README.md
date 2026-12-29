# nunchi

Live Korean ↔ English transcription and translation for meetings. Next.js PWA powered by
self-hosted speech-to-text (Cohere Transcribe on vLLM, or Whisper on Speaches) and an
OpenAI-compatible LLM (Qwen on vLLM). For Cohere, set the `SPEACHES_*` variables and
`SPEECH_SHORT_CLIP_HINT_MS=1500` as shown in `.env.example`.

The implementation plan lives in the shared plan doc; decisions made while building are in
[`docs/DECISIONS.md`](docs/DECISIONS.md).

## Status

- **Phase 0 — scaffold and connectivity: done.** API routes, validated env, mock upstreams, smoke test.
- **Phase 1 — live MVP: done (verified against mocks in desktop Chromium).** Tap the mic and
  each sentence appears with its translation underneath: in-browser VAD (Silero v5) → WAV →
  job queue (2 at a time, retries, ordered by speech) → transcribe → streamed translation.
  Mic picker and noise-suppression toggle, level meter, language mode, glossary + meeting
  context, auto-scroll with a jump button, wake lock and interruption recovery, offline queueing,
  passcode prompt when `APP_ACCESS_TOKEN` is set. Still to check on real phones (iOS Safari,
  Android Chrome) against the real servers.
- **Phase 2 — quality: built; verified against mocks, tab sharing checked by hand in Chrome.** Cuckoo-style toolbar: an "All languages"
  filter (All / 한국어 / English — filters by language, not by original vs. translation), a
  side-by-side layout with one column per language (≥ 768 px), and a text-size button (S/M/L).
  These are remembered per device. The **Audio** settings (header ⋯ menu) add live-tuned speech detection
  (pause before a line ends 0.3–1.2 s, sensitivity, shortest speech), and on desktop Chrome a
  source picker: microphone, **tab audio** (video calls, YouTube), or both mixed. Still to run
  the Phase 2 acceptance check (10-minute sample: no junk lines, glossary names ≥ 90 % right, no
  line over 30 s) against the real servers.
- **Phase 3 — sessions: done for what's needed (verified against mocks).** Sessions are saved
  on the device (IndexedDB via Dexie) as you go, and come back after a reload or crash; lines
  that were still in flight show as failed, and interrupted translations can be retried. The
  home page lists recent sessions (title, date, listening time, first translated line) with
  rename and delete. A **Summary** tab streams an AI summary (overview, key points, decisions,
  action items, open questions) in Korean or English, rendered as GFM markdown, and saves it
  with the session. **Summary options** set the style (standard, brief, action items, detailed
  minutes), your own instructions, and on Server a **Higher quality** mode that thinks first. Search, Markdown export, Copy all and the installable PWA were left out
  on purpose: the goal is following Korean meetings, not archiving or sharing them.
- **Go live: done (verified against mocks in desktop Chromium).** One person records and shares a
  read-only link or QR code; see [Go live](#go-live).
- **Correcting lines: done (verified against mocks in desktop Chromium).** Tap a line and choose
  **Edit** to fix what was misheard; it is translated again, and live viewers see the correction.
- **Speaker labels and server storage: not planned for now.**
- **Engines (see [`docs/ENGINES-PLAN.md`](docs/ENGINES-PLAN.md)): Phases 0–2 done.** A
  **Processing** dialog (home header and the session ⋯ menu) picks where speech to text,
  translation and summary run: **Server** (this app's upstreams) or **Custom** (your own
  OpenAI-compatible server, called straight from the browser; see
  [Use your own server](#use-your-own-server-custom-endpoint)). On a laptop with a WebGPU
  graphics chip, the experimental **On-device** switch runs all three in the browser instead: Korean and
  English only, a 1.4 GB download once, and nothing sent to a server.

## Setup

Requires Node 22+ and pnpm 10.

```bash
pnpm install
cp .env.example .env.local   # fill in the real server URLs, model and header
```

## Commands

| Command                     | What it does                                                        |
| --------------------------- | ------------------------------------------------------------------- |
| `pnpm dev`                  | Dev server against the servers in `.env.local`                      |
| `pnpm mock`                 | Fake Speaches + vLLM on `http://localhost:8787/v1` (canned replies) |
| `pnpm dev:mock`             | Dev server pointed at the mock (uses `.env.mock`)                   |
| `pnpm smoke [wav]`          | Health → transcribe a clip → stream its translation, with timings   |
| `pnpm test`                 | Unit + route tests (Vitest, upstreams mocked with MSW)              |
| `pnpm typecheck`            | Next route types + `tsc`                                            |
| `pnpm lint` / `pnpm format` | ESLint / Prettier                                                   |
| `pnpm build`                | Production build (`output: 'standalone'` for Docker)                |

### Smoke test

Against the mock (no GPU servers needed):

```bash
pnpm mock            # terminal 1
pnpm dev:mock        # terminal 2
pnpm smoke           # terminal 3
```

The browser tests (`pnpm e2e`) start the mock and the built app themselves (set
`E2E_MOCK_PORT`, `E2E_PORT` or `E2E_CUSTOM_PORT` if 8788, 3100 or 3101 is taken). They cover the live session, the view filter, text size,
side-by-side layout, reload recovery, the summary tab, the recent-sessions list, the Processing dialog, a full session in Custom mode against a second app server with no upstreams, and tab-audio capture (Chromium's fake capture UI auto-accepts the share). It uses Playwright's
Chromium, or the one at `PLAYWRIGHT_CHROMIUM_PATH` if set. The speech fixture is the public-domain
JFK sample from whisper.cpp.

Against the real servers: run `pnpm dev` with `.env.local`, then
`pnpm smoke path/to/korean-clip.wav`. The committed `tests/fixtures/ko-sample.wav` is a
2 s tone (generated by `scripts/make-fixture.mjs`); Whisper will return nothing useful for it,
so use a real 16 kHz mono Korean recording. Set `SMOKE_BASE_URL` / `APP_ACCESS_TOKEN` if needed.

### Testing on a phone

The microphone needs HTTPS. On the same Wi-Fi, run `pnpm dev --experimental-https` and open the
LAN address on the phone (accept the self-signed certificate), or use a tunnel.

`pnpm install` copies the VAD model and ONNX runtime into `public/vad/` (git-ignored); they load
only when you first tap the microphone (~16 MB, cached afterwards).

## Docker

```bash
cp .env.example .env.local   # fill in the real server URLs, model and header
docker compose up -d --build
```

The app listens on `127.0.0.1:9083` (set `PORT` to change the host port). Put an HTTPS reverse
proxy such as nginx in front: browsers only allow the microphone over HTTPS (or on `localhost`).
The env file is read at container start, never baked into the image. After editing it, run
`docker compose up -d` again to recreate the container.

The app sends its own security headers (a Content Security Policy, `Permissions-Policy`,
`X-Frame-Options` and others; see `next.config.ts`). HSTS and rate limiting belong on the
proxy, which terminates HTTPS. For example, in nginx:

```nginx
# In the http block: 10 API requests a second per client address.
limit_req_zone $binary_remote_addr zone=nunchi_api:10m rate=10r/s;

server {
    listen 443 ssl;
    server_name nunchi.example.com;
    # ssl_certificate ... / ssl_certificate_key ...

    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 3m; # transcribe clips are at most 2 MB

    location /api/ {
        # Slows down guessing APP_ACCESS_TOKEN; a live session sends a few requests a second.
        limit_req zone=nunchi_api burst=40 nodelay;
        proxy_pass http://127.0.0.1:9083;
        proxy_set_header X-Request-ID $request_id; # the app logs it and sends it back
        proxy_buffering off; # translations and summaries stream
        proxy_read_timeout 1200s; # long summaries
    }
    location /live/ {
        access_log off; # the address is the key to a live transcript
        proxy_pass http://127.0.0.1:9083;
    }
    location / {
        proxy_pass http://127.0.0.1:9083;
    }
}
```

The configuration is checked once when the server starts (`instrumentation.ts`): an invalid
value stops it with an "Invalid server environment" message listing the problems, instead of
failing every request later. In production, a missing `APP_ACCESS_TOKEN` logs a warning,
since anyone who finds the URL could then use your GPU servers.

### Logs

The server logs one line per API request with its timings and sizes, never transcript or
prompt text. In production the lines are JSON (`time`, `level`, `route`, `rid`, `msg` and
numeric fields such as `ttftMs`), ready for a log collector; in development they read like
`[translate] ok open=120ms ttft=380ms dir=ko->en out=214ch total=1902ms rid=…`. Set
`LOG_FORMAT=json|pretty` to choose, and `LOG_LEVEL=debug|info|warn|error` (default `info`,
`debug` in development; successful requests that have no timing line, such as health checks,
are logged at `debug`).

Every API response carries an `x-request-id` header, also logged as `rid`: the proxy's
`X-Request-ID` when it sends one (as in the nginx example above), otherwise a new UUID. This
server's own credentials (`LLM_HEADER_VALUE`, `LLM_API_KEY`, `SPEACHES_API_KEY`,
`APP_ACCESS_TOKEN`) are replaced with `[redacted]` in logged upstream errors.

## Go live

In a session, **Go live** gives a link and a QR code. Anyone who opens it reads along without a
microphone or passcode: the lines as they are spoken, with the host's translation, in their own
language filter, layout and text size. They don't see the glossary, the meeting context or error
details, and see the summary only after the host taps **Share summary**.

- **Stopping the recording** ends the session, and the link stays readable for one hour. Listening
  again within that hour continues on the same link.
- **Stop sharing** closes the link at once. Deleting the session does the same.
- If the host's connection drops, recording continues and viewers catch up afterwards. A reload of
  the host's page, or a restart of the server, continues on the same link.
- With On-device processing the host must first agree that the text goes through this server.

Transcripts are held in the server's memory only, never on disk. That means the app must run as
**one server process**: with several, viewers could reach one that doesn't have the session.
Limits: 20 live sessions, 100 viewers each (300 in total), 12 hours, and about 600,000 characters,
after which the oldest lines are dropped.

The link is all it takes to read a transcript. The app doesn't log it, but a proxy's access log
records page addresses, so turn that off for `/live/` (see the nginx example).

## Use your own server (Custom endpoint)

In **Processing**, set any task to **Custom** and point it at an OpenAI-compatible server.
The browser calls that server directly: its URL and API key are stored in this browser only and
never pass through the nunchi server. The app server's own upstreams can even be left empty
(`SPEACHES_BASE_URL`, `LLM_BASE_URL`), and a custom endpoint on `localhost` keeps working
offline.

Speech to text needs `/v1/audio/transcriptions` (Whisper-style); translation and summary need
`/v1/chat/completions`. The summary uses the translation server unless you switch off "Same as
translation". Use **Test connection** after filling in a task: it tells a wrong URL, a CORS
block, a refused key and a missing model apart.

Example: everything on your laptop.

```bash
# Translation and summary: Ollama (http://localhost:11434/v1)
ollama pull qwen3:4b
ollama serve

# Speech to text: Speaches (http://localhost:8000/v1). Use the latest-cuda tag with an NVIDIA GPU.
docker run --rm -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu
```

Then in Processing pick the Ollama and Speaches presets and enter the models (e.g.
`qwen3:4b`, and a Whisper model your Speaches has, such as `Systran/faster-whisper-large-v3`;
see the Speaches docs for downloading models). LM Studio works the same way on
`http://localhost:1234/v1`. For vLLM with Qwen3, turn on "Disable thinking" under More options.

**CORS.** The server must allow requests from the page's address, or the browser blocks the
response:

- Ollama already allows pages on `localhost`. If nunchi runs on another address (e.g. your
  HTTPS domain), start Ollama with that address in `OLLAMA_ORIGINS`, e.g.
  `OLLAMA_ORIGINS=https://nunchi.example.com ollama serve`.
- LM Studio: turn on CORS in its server settings.
- vLLM: `--allowed-origins` (with `--allowed-headers` if you send a custom header).
- Speaches and anything else: check its CORS setting.

**HTTPS and localhost.** A page served over `https://` can't call plain `http://` on another
machine (mixed content): give that server HTTPS too. `http://localhost` is the exception in
Chrome and Edge, which may first ask to allow access to devices on your local network. If your
browser still blocks it, open nunchi itself on `http://localhost`.

## API

All routes return errors as `{ error: { code, message } }` and require the `x-nunchi-token`
header when `APP_ACCESS_TOKEN` is set. Upstream error bodies are logged, never forwarded.

`POST /api/unlock` with `{ "passcode": "…" }` returns `{ token, expiresAt }`: a token signed
with the passcode that expires after 7 days. The browser stores only this token, never the
passcode, so someone reading `localStorage` on a shared computer can't learn the passcode and
loses access when the token expires. Changing `APP_ACCESS_TOKEN` revokes every token at once.
`x-nunchi-token` accepts either the token or the passcode itself (for scripts like the smoke
test).

Each upstream is optional. Leave `SPEACHES_BASE_URL` empty (or both `LLM_BASE_URL` and
`LLM_MODEL`) and the routes for that service answer `503` with code `not_configured`; the
Processing settings then show Server as not available for that task.

- `GET /api/health` → `{ speaches, llm }`, each `'ok' | 'error' | 'not_configured'`
- `POST /api/transcribe` (multipart: `audio` ≤ 2 MB, `language` `ko|en|auto`, `prompt` ≤ 200
  chars) → `{ text, language, durationMs, segments: [{ text, noSpeechProb, avgLogprob }] }`.
  The audio must be a 16 kHz mono 16-bit PCM WAV (what the app records); anything else is
  rejected with `400`. In auto mode, a language outside Korean/English triggers one
  re-transcription as Korean; a server that reports no language has it read off the text.
  `partial=1` marks a live draft: one upstream call, no re-transcription.
- `POST /api/translate` (JSON: `text, sourceLang, targetLang, context[≤5], glossary, meetingContext?`)
  → streamed `text/plain`. Qwen thinking is disabled via `chat_template_kwargs`, and any
  `<think>` block is stripped anyway. An empty result is retried once at temperature 0.
- `POST /api/summarize` (JSON: `utterances[{ seq, sourceText, translation? }]` ≤ 5000,
  `glossary, meetingContext?, outputLang, style?, instructions?, thinking?`) → streamed markdown.
  `style` is `standard|brief|actions|detailed`, `instructions` ≤ 1000 chars; `thinking` lets Qwen
  reason before the final answer (never streamed). Transcripts over ~24k
  characters are summarized in parts (two at a time) and the parts merged into one summary.
  Transcripts over 300,000 characters (well past a two-hour meeting) are rejected with `413`.
- `POST /api/broadcast` (JSON: `{ hostKey? }`) → `{ hostKey, code }`: starts a live session, or
  reopens one after a restart. `PUT` publishes changes and `DELETE` stops sharing; both take the
  host key in `x-nunchi-host-key` instead of the passcode.
- `GET /api/broadcast/watch` with the link's code in `x-nunchi-live-code` → server-sent events: a
  snapshot, then updates. No passcode. `404` for an unknown code, `410` once it is over.

Request bodies are size-checked before they are read: oversized requests get `413`.
