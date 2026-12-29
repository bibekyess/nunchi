import type { Engines, TranslateEngine, TranslateRequest } from '@/lib/engines/types';
import type { Clip } from '@/lib/audio/vad';
import { detectScript } from '@/lib/core/detect-script';
import { EngineError } from '@/lib/errors';
import { isAutoLang, langName } from '@/lib/languages';
import type { SessionState } from '@/lib/session/store';
import type { TranscriptionResult, TranslationContextItem, Utterance } from '@/lib/types';
import { Semaphore } from '@/lib/util/concurrency';
import { pickDirection } from './direction';
import { hallucinationReason } from './hallucinations';
import { joinAudio, shouldRejoin, splitAtBoundary, type RejoinLine } from './rejoin';
import { buildWhisperPrompt } from './whisper-prompt';

export const CONCURRENCY = 2;
export const BACKOFF_MS = [1000, 3000];
export const CONTEXT_LINES = 5;
export const MAX_PENDING_CLIPS = 50; // ~15 MB of audio
/** Longest line that can be typed in: what the translate and summarize routes accept. */
export const MAX_LINE_CHARS = 2000;

export interface QueueDeps {
  getState: () => SessionState;
  /** The engines chosen right now; read per job, so a change applies from the next line. */
  engines: () => Pick<Engines, 'speech' | 'translate'>;
  newId: () => string;
  sleep: (ms: number) => Promise<void>;
  /** Resolves once the browser is online (at once if it already is); rejects when `signal` aborts. */
  waitForOnline: (signal?: AbortSignal) => Promise<void>;
  /** Whether lines cut mid-word are rejoined (Audio settings); read per line. On when omitted. */
  rejoinEnabled?: () => boolean;
}

/** Thrown inside a job whose clip was dropped; ends the job without touching its row. */
const dropped = () => new DOMException('The clip was dropped.', 'AbortError');

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * One job per utterance clip: transcribe → filter → translate (streamed). Jobs run with
 * limited concurrency and may finish out of order; the UI always renders by `seq`.
 */
export class PipelineQueue {
  private nextSeq = 0;
  /** Audio is kept only until transcription succeeds, for retries. Never persisted. */
  private readonly clips = new Map<string, Clip>();
  /** Cancels the transcription job of each utterance that has one running or waiting. */
  private readonly jobs = new Map<string, AbortController>();
  /** Cancels the translation of each utterance that has one running, when it is revised. */
  private readonly translations = new Map<string, AbortController>();
  /** The latest line's clip, kept after transcription so the next line can be joined to it. */
  private recent: { id: string; seq: number; clip: Clip } | null = null;
  /** Lines already rewritten by a rejoin; each changes at most once. */
  private readonly revised = new Set<string>();
  private readonly transcribeSlots = new Semaphore(CONCURRENCY);
  private readonly translateSlots = new Semaphore(CONCURRENCY);
  private readonly abort = new AbortController();

  constructor(private readonly deps: QueueDeps) {
    const ids = deps.getState().ids;
    const byId = deps.getState().byId;
    // Continue numbering after anything already in the session.
    this.nextSeq = ids.length ? byId[ids[ids.length - 1]].seq + 1 : 0;
  }

  get pendingClips() {
    return this.clips.size;
  }

  /** Transcriptions running or waiting (for the network or a slot); failed lines don't count. */
  get activeTranscriptions() {
    return this.jobs.size;
  }

  /**
   * Adds a clip as a new utterance and starts its job. `draft` is what the live preview heard
   * while it was spoken, shown until the real transcription. Returns its id ('' once disposed).
   */
  enqueue(clip: Clip, draft?: string): string {
    // A recorder can still deliver a clip while the session is being torn down.
    if (this.signal.aborted) return '';
    const { session, addUtterance } = this.deps.getState();
    const id = this.deps.newId();
    addUtterance({
      id,
      sessionId: session?.id ?? '',
      seq: this.nextSeq++,
      startedAt: clip.startedAt,
      durationMs: clip.durationMs,
      status: 'transcribing',
      ...(draft ? { draft } : {}),
    });
    this.clips.set(id, clip);
    this.evictOldClips();
    void this.runTranscribe(id);
    return id;
  }

  /** A live-preview draft that arrived after its line became a row; ignored once transcribed. */
  showDraft(id: string, draft: string) {
    const u = this.deps.getState().byId[id];
    if (u?.status === 'transcribing' && !u.sourceText) this.patch(id, { draft });
  }

  /** How the line being spoken right now would be transcribed (for live drafts). */
  draftOptions() {
    const { session } = this.deps.getState();
    const source = session?.mode.source ?? 'auto';
    return {
      language: source,
      prompt: buildWhisperPrompt(session?.glossary ?? [], this.previousSource(this.nextSeq)),
      hint: source === 'auto' ? this.previous(this.nextSeq, 'sourceLang') : undefined,
    };
  }

  /** The text of the last line so far, to drop a draft that just repeats it. */
  lastSource(): string | undefined {
    return this.previousSource(this.nextSeq);
  }

  /** Retry a failed utterance from wherever it failed. */
  retry(id: string) {
    const u = this.deps.getState().byId[id];
    if (!u || u.status !== 'error') return;
    if (this.clips.has(id)) void this.runTranscribe(id);
    else if (u.sourceText && u.sourceLang && u.targetLang) void this.runTranslate(id);
  }

  /**
   * Replaces a misheard line's text with what the user typed and translates it again. The new
   * text shows at once, and is kept if the translation fails. Later lines stay as they are.
   */
  edit(id: string, text: string) {
    const { byId, session, editLine } = this.deps.getState();
    const u = byId[id];
    const sourceText = text.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS);
    if (this.signal.aborted || !u?.sourceText || !u.sourceLang || !u.targetLang) return;
    if (!sourceText || sourceText === u.sourceText) return;

    // In auto mode the language may have been misheard too: follow what was typed.
    const swap = session?.mode.source === 'auto' && detectScript(sourceText) === u.targetLang;
    editLine(id, {
      sourceText,
      ...(swap && { sourceLang: u.targetLang, targetLang: u.sourceLang }),
    });
    void this.runTranslate(id);
  }

  retryAllFailed() {
    const { ids, byId } = this.deps.getState();
    for (const id of ids) if (byId[id].status === 'error') this.retry(id);
  }

  failedCount(): number {
    const { ids, byId } = this.deps.getState();
    return ids.filter((id) => byId[id].status === 'error').length;
  }

  canRetry(id: string): boolean {
    const u = this.deps.getState().byId[id];
    return Boolean(u && (this.clips.has(id) || u.sourceText));
  }

  dispose() {
    this.abort.abort();
    this.clips.clear();
    this.jobs.clear();
    this.translations.clear();
    this.recent = null;
  }

  private get signal() {
    return this.abort.signal;
  }

  private patch(id: string, patch: Partial<Utterance>) {
    if (!this.signal.aborted) this.deps.getState().patchUtterance(id, patch);
  }

  private fail(id: string, err: unknown) {
    if (this.signal.aborted || (err as Error)?.name === 'AbortError') return;
    if (err instanceof EngineError && err.needsPasscode) {
      this.deps.getState().setNeedsAccessToken(true);
    }
    const message = err instanceof EngineError ? err.message : 'Something went wrong';
    this.patch(id, { status: 'error', error: message, draft: undefined });
  }

  /**
   * Runs `attempt` with retries for network/5xx errors. Engines that need the network wait
   * for connectivity first; on-device ones run offline. `signal` ends the wait.
   */
  private async withRetries<T>(
    engine: { needsNetwork: boolean },
    attempt: () => Promise<T>,
    signal: AbortSignal = this.signal,
  ): Promise<T> {
    for (let i = 0; ; i++) {
      if (engine.needsNetwork) await this.deps.waitForOnline(signal);
      try {
        return await attempt();
      } catch (err) {
        const retryable = err instanceof EngineError && err.retryable;
        if (!retryable || i >= BACKOFF_MS.length || signal.aborted) throw err;
        await this.deps.sleep(BACKOFF_MS[i]);
      }
    }
  }

  /**
   * Past the cap, the oldest clips are dropped: their audio is let go and their jobs are
   * cancelled, so a dropped line is never sent later and keeps its error.
   */
  private evictOldClips() {
    while (this.clips.size > MAX_PENDING_CLIPS) {
      const oldest = this.clips.keys().next().value as string;
      this.clips.delete(oldest);
      this.jobs.get(oldest)?.abort();
      this.jobs.delete(oldest);
      this.patch(oldest, {
        status: 'error',
        error: 'Dropped: too many lines were waiting',
      });
    }
  }

  /** The last line before `seq` that has `field`, skipping hidden lines. */
  private previous<K extends 'sourceText' | 'sourceLang'>(seq: number, field: K) {
    const { ids, byId } = this.deps.getState();
    for (let i = ids.length - 1; i >= 0; i--) {
      const u = byId[ids[i]];
      if (u.seq < seq && u[field] && u.status !== 'skipped') return u[field];
    }
    return undefined;
  }

  private previousSource(seq: number): string | undefined {
    return this.previous(seq, 'sourceText');
  }

  private context(seq: number): TranslationContextItem[] {
    const { ids, byId } = this.deps.getState();
    const items: TranslationContextItem[] = [];
    for (let i = ids.length - 1; i >= 0 && items.length < CONTEXT_LINES; i--) {
      const u = byId[ids[i]];
      if (u.seq < seq && u.status === 'done' && u.sourceText && u.translation) {
        items.unshift({ source: u.sourceText, translation: u.translation });
      }
    }
    return items;
  }

  private async runTranscribe(id: string) {
    const state = this.deps.getState();
    const u = state.byId[id];
    // Only the duration is kept here: the audio is looked up when it is sent, so a dropped
    // clip is not held in memory by its waiting job.
    const clipDurationMs = this.clips.get(id)?.durationMs;
    if (clipDurationMs === undefined || !u || !state.session) return;
    this.patch(id, { status: 'transcribing', error: undefined });

    this.jobs.get(id)?.abort();
    const job = new AbortController();
    this.jobs.set(id, job);
    const signal = AbortSignal.any([this.signal, job.signal]);
    /** The clip's audio, or a stop if it was dropped while this job waited. */
    const audio = () => {
      const clip = this.clips.get(id);
      if (!clip || signal.aborted) throw dropped();
      return clip.audio;
    };

    const { mode, glossary } = state.session;
    const { speech, translate } = this.deps.engines();
    let result: TranscriptionResult;
    try {
      result = await this.transcribeSlots.run(() =>
        this.withRetries(
          speech,
          async () =>
            speech.transcribe(audio(), {
              language: mode.source,
              prompt: buildWhisperPrompt(glossary, this.previousSource(u.seq)),
              hint: mode.source === 'auto' ? this.previous(u.seq, 'sourceLang') : undefined,
              signal,
            }),
          signal,
        ),
      );
    } catch (err) {
      if (job.signal.aborted) return; // a dropped clip keeps its error
      const { source } = mode;
      const refused = err instanceof EngineError && err.kind === 'bad_request';
      // A session saved in a direction the menu no longer offers, e.g. Nepali on Cohere.
      if (refused && source !== 'auto' && !isAutoLang(source)) {
        const message = `The speech-to-text server refused this clip. It may not support ${langName(source)}; pick another direction in the language menu.`;
        this.fail(id, new EngineError('bad_request', message));
      } else {
        this.fail(id, err);
      }
      return;
    } finally {
      if (this.jobs.get(id) === job) this.jobs.delete(id);
    }
    const clip = this.clips.get(id);
    if (signal.aborted || !clip) return;
    this.clips.delete(id); // transcription succeeded; only `recent` may keep the audio

    const reason = hallucinationReason({
      result,
      clipDurationMs,
      previousText: this.previousSource(u.seq),
      auto: mode.source === 'auto',
    });
    if (reason) {
      this.patch(id, { status: 'skipped', sourceText: result.text || undefined, draft: undefined });
      return;
    }

    const { sourceLang, targetLang } = pickDirection(
      this.deps.getState().session?.mode ?? mode,
      result.language,
    );
    // A server that gives no segments (Cohere Transcribe) has no word timings to split by either.
    const rejoined = result.segments.length
      ? await this.rejoin(u.seq, { text: result.text, lang: sourceLang, clip }, signal)
      : undefined;
    if (signal.aborted) return;
    // A line split off by a rejoin starts with the tail of the cut word: never join it again.
    if (rejoined === undefined && (!this.recent || this.recent.seq < u.seq)) {
      this.recent = { id, seq: u.seq, clip };
    }
    const text = rejoined ?? result.text;
    this.patch(id, {
      sourceText: text,
      sourceLang,
      targetLang,
      status: 'translating',
      draft: undefined,
    });
    // A line heard on the device stays there, even if On-device was switched off meanwhile.
    await this.runTranslate(id, speech.id === 'device' ? translate : undefined);
  }

  /**
   * When this line and the one before look like one word cut in two, transcribes their
   * audio again as one clip and splits the text where the first clip ended. The previous
   * line is revised in place. Returns this line's new text, or undefined to keep both lines
   * as heard.
   */
  private async rejoin(
    seq: number,
    line: RejoinLine,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const { byId, session } = this.deps.getState();
    const recent = this.recent;
    const prev = recent ? byId[recent.id] : undefined;
    if (
      !recent ||
      !session ||
      this.deps.rejoinEnabled?.() === false ||
      !prev?.sourceText ||
      !prev.sourceLang ||
      prev.seq !== seq - 1 ||
      (prev.status !== 'done' && prev.status !== 'translating') ||
      this.revised.has(prev.id) ||
      prev.editedAt ||
      !shouldRejoin({ text: prev.sourceText, lang: prev.sourceLang, clip: recent.clip }, line)
    ) {
      return undefined;
    }

    const { audio, boundaryMs } = joinAudio(recent.clip, line.clip);
    const speech = this.deps.engines().speech;
    let result: TranscriptionResult;
    try {
      result = await this.transcribeSlots.run(() =>
        speech.transcribe(audio, {
          language: session.mode.source,
          prompt: buildWhisperPrompt(session.glossary, this.previousSource(prev.seq)),
          words: true,
          signal,
        }),
      );
    } catch {
      return undefined;
    }

    const doubtful = hallucinationReason({
      result,
      clipDurationMs: recent.clip.durationMs + line.clip.durationMs,
      previousText: this.previousSource(prev.seq),
      auto: session.mode.source === 'auto',
    });
    const mode = this.deps.getState().session?.mode ?? session.mode;
    const lang = pickDirection(mode, result.language).sourceLang;
    if (signal.aborted || doubtful || !result.text || lang !== prev.sourceLang) return undefined;

    // Corrected by hand while the audio was transcribed again: the typed text wins.
    if (this.deps.getState().byId[prev.id]?.editedAt) return undefined;

    // No word timings, timings that don't fit the text, or a half left empty: keep what was
    // heard rather than hide a line.
    const halves = splitAtBoundary(result.text, result.words, boundaryMs);
    if (!halves?.[0] || !halves[1]) return undefined;
    const [first, rest] = halves;
    this.revised.add(prev.id);
    void this.revise(prev.id, first);
    return rest;
  }

  private async runTranslate(id: string, translator?: TranslateEngine) {
    const u = this.deps.getState().byId[id];
    const body = u?.sourceText && this.translateBody(u, u.sourceText);
    if (!body) return;
    this.patch(id, { status: 'translating', translation: '', error: undefined });

    const job = this.beginTranslation(id);
    const signal = AbortSignal.any([this.signal, job.signal]);
    const append = (delta: string) => {
      if (!signal.aborted) this.deps.getState().appendTranslation(id, delta);
    };
    try {
      const text = await this.translateText(
        body,
        signal,
        append,
        () => {
          if (!signal.aborted) this.patch(id, { translation: '' }); // a retried stream starts over
        },
        translator,
      );
      if (!signal.aborted) this.patch(id, { status: 'done', translation: text });
    } catch (err) {
      if (!job.signal.aborted) this.fail(id, err);
    } finally {
      this.endTranslation(id, job);
    }
  }

  /**
   * Gives a line new source text. The translation is done out of sight (cancelling one still
   * streaming), so the row changes once, text and translation together.
   */
  private async revise(id: string, sourceText: string) {
    const u = this.deps.getState().byId[id];
    const body = u && this.translateBody(u, sourceText);
    if (!body) return;

    const job = this.beginTranslation(id);
    const signal = AbortSignal.any([this.signal, job.signal]);
    try {
      const translation = await this.translateText(body, signal);
      if (!signal.aborted) {
        this.patch(id, { sourceText, translation, status: 'done', error: undefined });
      }
    } catch (err) {
      if (job.signal.aborted) return;
      this.patch(id, { sourceText, translation: '' }); // a retry translates the new text
      this.fail(id, err);
    } finally {
      this.endTranslation(id, job);
    }
  }

  private translateBody(u: Utterance, text: string): TranslateRequest | undefined {
    const { session } = this.deps.getState();
    if (!session || !u.sourceLang || !u.targetLang) return undefined;
    return {
      text,
      sourceLang: u.sourceLang,
      targetLang: u.targetLang,
      context: this.context(u.seq),
      glossary: session.glossary,
      meetingContext: session.meetingContext,
    };
  }

  /** Translates one line, once more deterministically if it comes back untranslated. */
  private async translateText(
    body: TranslateRequest,
    signal: AbortSignal,
    onDelta: (delta: string) => void = () => {},
    onAttempt: () => void = () => {},
    translator = this.deps.engines().translate,
  ): Promise<string> {
    const streamOnce = (request: TranslateRequest) =>
      this.withRetries(
        translator,
        async () => {
          onAttempt();
          return translator.translate(request, onDelta, signal);
        },
        signal,
      );

    let text = await this.translateSlots.run(() => streamOnce(body));
    const untranslated =
      text.trim() === '' ||
      (body.sourceLang !== body.targetLang && normalize(text) === normalize(body.text));
    if (untranslated) {
      text = await this.translateSlots.run(() => streamOnce({ ...body, retry: true }));
    }
    return text.trim();
  }

  /** Registers a line's translation, cancelling one still running for it. */
  private beginTranslation(id: string): AbortController {
    this.translations.get(id)?.abort();
    const job = new AbortController();
    this.translations.set(id, job);
    return job;
  }

  private endTranslation(id: string, job: AbortController) {
    if (this.translations.get(id) === job) this.translations.delete(id);
  }
}
