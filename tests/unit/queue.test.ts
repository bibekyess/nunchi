import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clip } from '@/lib/audio/vad';
import { ApiError } from '@/lib/engines/server';
import type { SpeechEngine, TranslateEngine, TranslateRequest } from '@/lib/engines/types';
import { EngineError } from '@/lib/errors';
import { MAX_PENDING_CLIPS, PipelineQueue, type QueueDeps } from '@/lib/pipeline/queue';
import { sessionStore } from '@/lib/session/store';
import type { TranscriptionResult } from '@/lib/types';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tr = (text: string, language = 'ko'): TranscriptionResult => ({
  text,
  language,
  durationMs: 1000,
  segments: [{ text, noSpeechProb: 0.01, avgLogprob: -0.2 }],
});

/** Clips start 10 s apart, too far to be joined, unless `startedAt` says otherwise. */
let clock = 0;
const clip = (ms = 1500, startedAt = (clock += 10_000)): Clip => ({
  audio: new Float32Array(16 * ms),
  startedAt,
  durationMs: ms,
});

/** Lets queued promise chains run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

type Transcribe = SpeechEngine['transcribe'];
type Translate = TranslateEngine['translate'];

/** Queue deps with mock engines; `transcribe` / `translate` override what the engines do. */
interface TestDeps extends QueueDeps {
  transcribe: Transcribe;
  translate: Translate;
}

let n = 0;
function makeDeps(
  over: Partial<Omit<QueueDeps, 'engines'>> & {
    transcribe?: Transcribe;
    translate?: Translate;
    needsNetwork?: boolean;
  } = {},
): TestDeps {
  const {
    transcribe = vi.fn(async () => tr('안녕하세요.')),
    translate = vi.fn(async (_body: TranslateRequest, onDelta: (d: string) => void) => {
      onDelta('Hello.');
      return 'Hello.';
    }),
    needsNetwork = true,
    ...rest
  } = over;
  const status = async () => ({ state: 'ready' as const });
  return {
    getState: sessionStore.getState,
    engines: () => ({
      speech: { id: 'server', needsNetwork, status, transcribe },
      translate: { id: 'server', needsNetwork, status, translate },
    }),
    transcribe,
    translate,
    newId: () => `u${n++}`,
    sleep: vi.fn(async () => {}),
    waitForOnline: async () => {},
    ...rest,
  };
}

const state = () => sessionStore.getState();
const ordered = () => state().ids.map((id) => state().byId[id]);

beforeEach(() => {
  n = 0;
  clock = 0;
  sessionStore.setState({ session: null });
  state().startSession(`s${Math.random()}`);
});

describe('PipelineQueue', () => {
  it('adds a placeholder immediately, then fills in source and translation', async () => {
    const deps = makeDeps();
    const q = new PipelineQueue(deps);
    const c = clip();
    const id = q.enqueue(c);
    expect(state().byId[id]).toMatchObject({ seq: 0, status: 'transcribing', durationMs: 1500 });

    await flush();
    expect(state().byId[id]).toMatchObject({
      status: 'done',
      sourceText: '안녕하세요.',
      sourceLang: 'ko',
      targetLang: 'en',
      translation: 'Hello.',
    });
    expect(q.pendingClips).toBe(0); // audio discarded after transcription
    // Engines get the raw samples and encode them as they need.
    expect(deps.transcribe).toHaveBeenCalledWith(
      c.audio,
      expect.objectContaining({ language: 'auto' }),
    );
  });

  it('shows the live draft until the transcription replaces it', async () => {
    const pending = deferred<TranscriptionResult>();
    const deps = makeDeps({ transcribe: vi.fn(() => pending.promise) });
    const q = new PipelineQueue(deps);
    const id = q.enqueue(clip(), '안녕하세');
    expect(state().byId[id]).toMatchObject({ status: 'transcribing', draft: '안녕하세' });
    q.showDraft(id, '안녕하세요'); // a later draft that was still on its way
    expect(state().byId[id].draft).toBe('안녕하세요');

    pending.resolve(tr('안녕하세요.'));
    await flush();
    expect(state().byId[id]).toMatchObject({ status: 'done', sourceText: '안녕하세요.' });
    expect(state().byId[id].draft).toBeUndefined();
    q.showDraft(id, 'late'); // too late: the line is final
    expect(state().byId[id].draft).toBeUndefined();
  });

  it('never sends a line heard on the device to a server after a switch', async () => {
    const pending = deferred<TranscriptionResult>();
    const server = makeDeps();
    const device = makeDeps({ transcribe: () => pending.promise, needsNetwork: false });
    let onDevice = true;
    const engines: QueueDeps['engines'] = () => {
      if (!onDevice) return server.engines();
      const { speech, translate } = device.engines();
      return { speech: { ...speech, id: 'device' }, translate: { ...translate, id: 'device' } };
    };
    const q = new PipelineQueue({ ...server, engines });
    q.enqueue(clip());
    onDevice = false;
    pending.resolve(tr('안녕하세요.'));
    await flush();
    expect(device.translate).toHaveBeenCalledTimes(1);
    expect(server.translate).not.toHaveBeenCalled();
    q.enqueue(clip(3000)); // the next line follows the new choice
    await flush();
    expect(server.translate).toHaveBeenCalledTimes(1);
  });

  it('drops the draft of a line whose transcription failed', async () => {
    const transcribe = vi.fn(async () => {
      throw new ApiError(400, 'bad_request', 'Bad audio.');
    });
    const q = new PipelineQueue(makeDeps({ transcribe }));
    const id = q.enqueue(clip(), '안녕하세');
    await flush();
    expect(state().byId[id].status).toBe('error');
    expect(state().byId[id].draft).toBeUndefined();
  });

  it('counts only transcriptions still running, not failed lines kept for retry', async () => {
    const transcribe = vi.fn(async () => {
      throw new ApiError(400, 'bad_request', 'Bad audio.');
    });
    const q = new PipelineQueue(makeDeps({ transcribe }));
    q.enqueue(clip());
    expect(q.activeTranscriptions).toBe(1);
    q.enqueue(clip());
    await flush();
    expect(q.pendingClips).toBe(2); // audio kept for a retry
    expect(q.activeTranscriptions).toBe(0);
  });

  it('keeps speech order when responses arrive out of order', async () => {
    const first = deferred<TranscriptionResult>();
    const second = deferred<TranscriptionResult>();
    const transcribe = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const translate = vi.fn(async (body: TranslateRequest, onDelta: (d: string) => void) => {
      onDelta(`EN(${body.text})`);
      return `EN(${body.text})`;
    });
    const q = new PipelineQueue(makeDeps({ transcribe, translate }));
    q.enqueue(clip());
    q.enqueue(clip());

    second.resolve(tr('두 번째'));
    await flush();
    expect(ordered().map((u) => u.status)).toEqual(['transcribing', 'done']);

    first.resolve(tr('첫 번째'));
    await flush();
    expect(ordered().map((u) => [u.seq, u.sourceText, u.translation])).toEqual([
      [0, '첫 번째', 'EN(첫 번째)'],
      [1, '두 번째', 'EN(두 번째)'],
    ]);
  });

  it('runs at most two transcriptions at once', async () => {
    const gates = [
      deferred<TranscriptionResult>(),
      deferred<TranscriptionResult>(),
      deferred<TranscriptionResult>(),
    ];
    let i = 0;
    const transcribe = vi.fn(() => gates[i++].promise);
    const q = new PipelineQueue(makeDeps({ transcribe }));
    q.enqueue(clip());
    q.enqueue(clip());
    q.enqueue(clip());
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(2);
    gates[0].resolve(tr('하나'));
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(3);
  });

  it('retries network and 5xx errors with backoff, then shows an error with retry', async () => {
    const sleep = vi.fn(async () => {});
    const transcribe = vi.fn(async (): Promise<TranscriptionResult> => {
      throw new ApiError(502, 'upstream_error', 'The speaches server returned an error.');
    });
    const deps = makeDeps({ transcribe, sleep });
    const q = new PipelineQueue(deps);
    const id = q.enqueue(clip());
    await flush();

    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1000], [3000]]);
    expect(state().byId[id]).toMatchObject({ status: 'error' });
    expect(q.canRetry(id)).toBe(true);

    transcribe.mockImplementation(async () => tr('다시'));
    q.retry(id);
    await flush();
    expect(state().byId[id]).toMatchObject({ status: 'done', sourceText: '다시' });
  });

  it('says when the server may not support a saved Nepali session, without retrying', async () => {
    const transcribe = vi.fn(async (): Promise<TranscriptionResult> => {
      throw new ApiError(400, 'bad_request', 'The speech-to-text server refused this clip.');
    });
    const q = new PipelineQueue(makeDeps({ transcribe }));
    state().setMode({ source: 'ne', target: 'en' });
    const nepali = q.enqueue(clip());
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(state().byId[nepali].error).toContain('may not support Nepali');

    state().setMode({ source: 'ko', target: 'en' });
    const korean = q.enqueue(clip());
    await flush();
    expect(state().byId[korean].error).toBe('The speech-to-text server refused this clip.');
  });

  it('retries every failed line from where it failed', async () => {
    let speechDown = true;
    let llmDown = true;
    let sentence = 0;
    const transcribe = vi.fn(async (): Promise<TranscriptionResult> => {
      if (speechDown) throw new ApiError(400, 'bad_request', 'Speech failed.');
      return tr(`문장 ${++sentence}.`); // distinct, so the repeat filter keeps them
    });
    const translate = vi.fn(async (_b: TranslateRequest, onDelta: (d: string) => void) => {
      if (llmDown) throw new ApiError(400, 'bad_request', 'Translation failed.');
      onDelta('Fine.');
      return 'Fine.';
    });
    const q = new PipelineQueue(makeDeps({ transcribe, translate }));
    speechDown = false;
    const translateFailed = q.enqueue(clip()); // transcribes, then fails to translate
    await flush();
    speechDown = true;
    const speechFailed = q.enqueue(clip()); // fails to transcribe
    await flush();
    expect(q.failedCount()).toBe(2);
    expect(state().byId[translateFailed].error).toBe('Translation failed.');
    expect(state().byId[speechFailed].error).toBe('Speech failed.');

    speechDown = false;
    llmDown = false;
    transcribe.mockClear();
    q.retryAllFailed();
    await flush();
    expect(q.failedCount()).toBe(0);
    expect(transcribe).toHaveBeenCalledTimes(1); // only the line whose audio failed
    expect(state().byId[translateFailed]).toMatchObject({ status: 'done', translation: 'Fine.' });
    expect(state().byId[speechFailed]).toMatchObject({ status: 'done', translation: 'Fine.' });
  });

  it('does not retry 4xx errors and flags a missing access token', async () => {
    const transcribe = vi.fn(async () => {
      throw new ApiError(401, 'unauthorized', 'Missing or wrong access token.');
    });
    const q = new PipelineQueue(makeDeps({ transcribe }));
    const id = q.enqueue(clip());
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(state().byId[id].status).toBe('error');
    expect(state().needsAccessToken).toBe(true);
  });

  it('skips hallucinated filler without translating it', async () => {
    const translate = vi.fn();
    const q = new PipelineQueue(
      makeDeps({ transcribe: vi.fn(async () => tr('시청해주셔서 감사합니다.')), translate }),
    );
    const id = q.enqueue(clip(3000));
    await flush();
    expect(state().byId[id].status).toBe('skipped');
    expect(translate).not.toHaveBeenCalled();
  });

  it('translates English to Korean in auto mode', async () => {
    const translate = vi.fn(async (body: TranslateRequest) => {
      expect(body).toMatchObject({ sourceLang: 'en', targetLang: 'ko' });
      return '네.';
    });
    const q = new PipelineQueue(
      makeDeps({ transcribe: vi.fn(async () => tr('Yes.', 'en')), translate }),
    );
    const id = q.enqueue(clip());
    await flush();
    expect(state().byId[id]).toMatchObject({ status: 'done', translation: '네.' });
  });

  it("hints the previous line's language in auto mode only", async () => {
    const transcribe = vi.fn(async () => tr('안녕하세요.'));
    const q = new PipelineQueue(makeDeps({ transcribe }));
    q.enqueue(clip());
    await flush();
    q.enqueue(clip());
    await flush();
    expect(transcribe.mock.calls.map((c) => (c as unknown[])[1])).toMatchObject([
      { hint: undefined },
      { hint: 'ko' },
    ]);

    state().setMode({ source: 'ko', target: 'en' });
    q.enqueue(clip());
    await flush();
    expect((transcribe.mock.calls[2] as unknown[])[1]).toMatchObject({ hint: undefined });
  });

  it('sends the five most recent finished lines as context, and the glossary', async () => {
    state().setGlossary([{ term: '지민', translation: 'Jimin' }]);
    const bodies: TranslateRequest[] = [];
    const transcribe = vi.fn();
    for (let i = 0; i < 7; i++) transcribe.mockResolvedValueOnce(tr(`문장 ${i}`));
    const translate = vi.fn(async (body: TranslateRequest) => {
      bodies.push(body);
      return `Line ${body.text.slice(3)}`;
    });
    const q = new PipelineQueue(makeDeps({ transcribe, translate }));
    for (let i = 0; i < 7; i++) {
      q.enqueue(clip());
      await flush();
    }
    const last = bodies.at(-1)!;
    expect(last.context.map((c) => c.source)).toEqual([
      '문장 1',
      '문장 2',
      '문장 3',
      '문장 4',
      '문장 5',
    ]);
    expect(last.glossary).toEqual([{ term: '지민', translation: 'Jimin' }]);
    // The Whisper prompt carries glossary terms and the previous sentence.
    expect(transcribe.mock.calls.at(-1)?.[1]).toMatchObject({ prompt: '지민. 문장 5' });
  });

  it('retries once at temperature 0 when the translation comes back untranslated', async () => {
    const translate = vi.fn().mockResolvedValueOnce('안녕하세요.').mockResolvedValueOnce('Hello.');
    const q = new PipelineQueue(makeDeps({ translate }));
    const id = q.enqueue(clip());
    await flush();
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls[1][0]).toMatchObject({ retry: true });
    expect(state().byId[id].translation).toBe('Hello.');
  });

  it('restarts a translation that failed mid-stream', async () => {
    let call = 0;
    const translate = vi.fn(async (_b: TranslateRequest, onDelta: (d: string) => void) => {
      onDelta('Hel');
      if (call++ === 0) throw new ApiError(0, 'stream_interrupted', 'interrupted');
      onDelta('lo.');
      return 'Hello.';
    });
    const q = new PipelineQueue(makeDeps({ translate }));
    const id = q.enqueue(clip());
    await flush();
    expect(state().byId[id]).toMatchObject({ status: 'done', translation: 'Hello.' });
  });

  it('waits for the network before sending', async () => {
    const online = deferred<void>();
    const transcribe = vi.fn(async () => tr('네.'));
    const q = new PipelineQueue(makeDeps({ transcribe, waitForOnline: () => online.promise }));
    q.enqueue(clip());
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
    online.resolve();
    await flush();
    expect(transcribe).toHaveBeenCalled();
  });

  it('runs on-device engines while offline', async () => {
    const transcribe = vi.fn(async () => tr('네.'));
    const q = new PipelineQueue(
      makeDeps({ transcribe, needsNetwork: false, waitForOnline: () => new Promise(() => {}) }),
    );
    const id = q.enqueue(clip());
    await flush();
    expect(transcribe).toHaveBeenCalled();
    expect(state().byId[id].status).toBe('done');
  });

  it('uses the engines chosen when each line starts', async () => {
    const first = vi.fn(async () => tr('하나.'));
    const second = vi.fn(async () => tr('둘.'));
    let current = first;
    const deps = makeDeps();
    const { speech, translate } = deps.engines();
    deps.engines = () => ({ speech: { ...speech, transcribe: current }, translate });
    const q = new PipelineQueue(deps);
    q.enqueue(clip());
    await flush();
    current = second; // the user switched engines between two lines
    q.enqueue(clip());
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(ordered().map((u) => u.sourceText)).toEqual(['하나.', '둘.']);
  });

  it('asks for the passcode only when the server engine says so', async () => {
    sessionStore.setState({ needsAccessToken: false });
    const transcribe = vi.fn(async () => {
      throw new EngineError('auth', 'Wrong API key.', { engine: 'endpoint' });
    });
    const q = new PipelineQueue(makeDeps({ transcribe }));
    const id = q.enqueue(clip());
    await flush();
    expect(state().byId[id]).toMatchObject({ status: 'error', error: 'Wrong API key.' });
    expect(state().needsAccessToken).toBe(false);
  });

  it('stops updating the store after dispose', async () => {
    const gate = deferred<TranscriptionResult>();
    const q = new PipelineQueue(makeDeps({ transcribe: () => gate.promise }));
    const id = q.enqueue(clip());
    q.dispose();
    gate.resolve(tr('늦은 답'));
    await flush();
    expect(state().byId[id].status).toBe('transcribing');
  });

  // Review finding C: past the cap, the oldest waiting clips are dropped for real.
  it('drops the oldest clips past the cap: never sent, error kept, audio let go', async () => {
    const online = deferred<void>();
    const transcribe = vi.fn(async () => tr('안녕하세요.'));
    const q = new PipelineQueue(makeDeps({ transcribe, waitForOnline: () => online.promise }));
    const clips = Array.from({ length: MAX_PENDING_CLIPS + 3 }, () => clip());
    const ids = clips.map((c) => q.enqueue(c));
    await flush();
    expect(q.pendingClips).toBe(MAX_PENDING_CLIPS);

    online.resolve(); // back online: the waiting jobs run
    for (let i = 0; i < 40; i++) await flush();

    const dropped = ids.slice(0, 3);
    for (const id of dropped) {
      expect(state().byId[id]).toMatchObject({
        status: 'error',
        error: 'Dropped: too many lines were waiting',
      });
    }
    const sent = transcribe.mock.calls.map((call) => (call as unknown[])[0]);
    for (const c of clips.slice(0, 3)) expect(sent).not.toContain(c.audio);
    expect(transcribe).toHaveBeenCalledTimes(MAX_PENDING_CLIPS);
    expect(state().byId[ids[3]].status).toBe('done');
  });

  // Review finding G: a job waiting for the network ends when the queue is disposed.
  it('cancels the wait for the network on dispose', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const q = new PipelineQueue(
      makeDeps({
        waitForOnline: (signal?: AbortSignal) => {
          signals.push(signal);
          return new Promise<void>(() => {});
        },
      }),
    );
    q.enqueue(clip());
    await flush();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    q.dispose();
    expect(signals[0]?.aborted).toBe(true);
  });

  it('ignores clips that arrive after dispose', async () => {
    const deps = makeDeps();
    const q = new PipelineQueue(deps);
    q.dispose();
    q.enqueue(clip());
    await flush();
    expect(state().ids).toHaveLength(0);
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(q.pendingClips).toBe(0);
  });

  describe('rejoining a line cut mid-word', () => {
    const words = [
      { word: ' I', start: 0, end: 0.2 },
      { word: ' went', start: 0.2, end: 0.4 },
      { word: ' to', start: 0.4, end: 0.5 },
      { word: ' hospital', start: 0.6, end: 1.2 }, // middle at 0.9 s: before the 1 s cut
      { word: ' for', start: 1.3, end: 1.5 },
      { word: ' checkup', start: 1.5, end: 1.9 },
    ];
    const joined = (withWords = true): TranscriptionResult => ({
      ...tr('I went to hospital for checkup', 'en'),
      ...(withWords && { words }),
    });
    const translate = vi.fn(async (body: TranslateRequest, onDelta: (d: string) => void) => {
      onDelta(`T(${body.text})`);
      return `T(${body.text})`;
    });

    /** Two back-to-back lines; `again` answers the joined re-transcription. */
    async function speak(first: string, again: () => Promise<TranscriptionResult>) {
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(tr(first, 'en'))
        .mockResolvedValueOnce(tr('petal for checkup', 'en'))
        .mockImplementationOnce(again);
      const q = new PipelineQueue(makeDeps({ transcribe, translate }));
      q.enqueue(clip(1000, 0));
      await flush();
      q.enqueue(clip(1000, 1000));
      for (let i = 0; i < 5; i++) await flush();
      return transcribe;
    }

    it('re-transcribes both clips as one and splits the text where the first ended', async () => {
      const transcribe = await speak('I went to hoss', async () => joined());
      expect(transcribe).toHaveBeenCalledTimes(3);
      const [audio, opts] = transcribe.mock.calls[2];
      expect((audio as Float32Array).length).toBe(32_000);
      expect(opts).toMatchObject({ words: true });
      expect(ordered().map((u) => [u.status, u.sourceText, u.translation])).toEqual([
        ['done', 'I went to hospital', 'T(I went to hospital)'],
        ['done', 'for checkup', 'T(for checkup)'],
      ]);
    });

    it('changes the earlier line once, text and translation together', async () => {
      const seen: [string | undefined, string | undefined][] = [];
      const stop = sessionStore.subscribe((s) => {
        const u = s.byId[s.ids[0]];
        if (u?.status === 'done') seen.push([u.sourceText, u.translation]);
      });
      await speak('I went to hoss', async () => joined());
      stop();
      expect([...new Map(seen.map((v) => [v.join('|'), v])).values()]).toEqual([
        ['I went to hoss', 'T(I went to hoss)'],
        ['I went to hospital', 'T(I went to hospital)'],
      ]);
    });

    it('keeps both lines as heard when the server gives no word timings', async () => {
      await speak('I went to hoss', async () => joined(false));
      expect(ordered().map((u) => [u.status, u.sourceText])).toEqual([
        ['done', 'I went to hoss'],
        ['done', 'petal for checkup'],
      ]);
    });

    it('does not try with a server that gives no segments (Cohere Transcribe)', async () => {
      const bare = (text: string) => ({ ...tr(text, 'en'), segments: [] });
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(bare('I went to hoss'))
        .mockResolvedValueOnce(bare('petal for checkup'));
      const q = new PipelineQueue(makeDeps({ transcribe, translate }));
      q.enqueue(clip(1000, 0));
      await flush();
      q.enqueue(clip(1000, 1000));
      for (let i = 0; i < 5; i++) await flush();
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(ordered().map((u) => u.sourceText)).toEqual(['I went to hoss', 'petal for checkup']);
    });

    it('never hides a line whose words all land in the earlier one', async () => {
      await speak('I went to hoss', async () => ({
        ...joined(),
        words: words.map((w) => ({ ...w, start: 0, end: 0.1 })),
      }));
      expect(ordered().map((u) => [u.status, u.sourceText])).toEqual([
        ['done', 'I went to hoss'],
        ['done', 'petal for checkup'],
      ]);
    });

    it('does nothing when switched off in the audio settings', async () => {
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(tr('I went to hoss', 'en'))
        .mockResolvedValueOnce(tr('petal for checkup', 'en'));
      const q = new PipelineQueue(makeDeps({ transcribe, translate, rejoinEnabled: () => false }));
      q.enqueue(clip(1000, 0));
      await flush();
      q.enqueue(clip(1000, 1000));
      for (let i = 0; i < 5; i++) await flush();
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(ordered().map((u) => u.sourceText)).toEqual(['I went to hoss', 'petal for checkup']);
    });

    it('keeps both lines as heard when the word timings do not fit the text', async () => {
      await speak('I went to hoss', async () => ({
        ...joined(),
        words: [{ word: ' walked', start: 0, end: 0.5 }],
      }));
      expect(ordered().map((u) => u.sourceText)).toEqual(['I went to hoss', 'petal for checkup']);
    });

    it('never joins a line split off by a rejoin with the next one', async () => {
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(tr('I went to hoss', 'en'))
        .mockResolvedValueOnce(tr('petal for checkup', 'en'))
        .mockResolvedValueOnce(joined())
        .mockResolvedValueOnce(tr('and then home', 'en'));
      const q = new PipelineQueue(makeDeps({ transcribe, translate }));
      for (const startedAt of [0, 1000, 2000]) {
        q.enqueue(clip(1000, startedAt));
        for (let i = 0; i < 5; i++) await flush();
      }
      expect(transcribe).toHaveBeenCalledTimes(4);
      expect(ordered().map((u) => u.sourceText)).toEqual([
        'I went to hospital',
        'for checkup',
        'and then home',
      ]);
    });

    it('leaves a finished sentence alone', async () => {
      const transcribe = await speak('I went home.', async () => joined());
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(ordered().map((u) => u.sourceText)).toEqual(['I went home.', 'petal for checkup']);
    });

    it('keeps both lines as heard when the re-transcription fails', async () => {
      await speak('I went to hoss', async () => {
        throw new ApiError(502, 'upstream_error', 'The speaches server returned an error.');
      });
      expect(ordered().map((u) => [u.status, u.sourceText])).toEqual([
        ['done', 'I went to hoss'],
        ['done', 'petal for checkup'],
      ]);
    });

    it('leaves a line alone that was corrected during the re-transcription', async () => {
      const again = deferred<TranscriptionResult>();
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(tr('I went to hoss', 'en'))
        .mockResolvedValueOnce(tr('petal for checkup', 'en'))
        .mockImplementationOnce(() => again.promise);
      const q = new PipelineQueue(makeDeps({ transcribe, translate }));
      const first = q.enqueue(clip(1000, 0));
      await flush();
      q.enqueue(clip(1000, 1000));
      await flush();
      expect(transcribe).toHaveBeenCalledTimes(3);
      q.edit(first, 'I went to the hospital');
      again.resolve(joined());
      for (let i = 0; i < 5; i++) await flush();
      expect(ordered().map((u) => [u.sourceText, u.translation])).toEqual([
        ['I went to the hospital', 'T(I went to the hospital)'],
        ['petal for checkup', 'T(petal for checkup)'],
      ]);
    });

    it('does not start on a line that was already corrected', async () => {
      const transcribe = vi
        .fn()
        .mockResolvedValueOnce(tr('I went to hoss', 'en'))
        .mockResolvedValueOnce(tr('petal for checkup', 'en'));
      const q = new PipelineQueue(makeDeps({ transcribe, translate }));
      const first = q.enqueue(clip(1000, 0));
      await flush();
      q.edit(first, 'I went to hosp');
      await flush();
      q.enqueue(clip(1000, 1000));
      for (let i = 0; i < 5; i++) await flush();
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(ordered()[0].sourceText).toBe('I went to hosp');
    });
  });

  describe('correcting a line by hand', () => {
    it('shows the new text at once and translates only that line again', async () => {
      const pending = deferred<string>();
      const translate = vi.fn<Translate>(async () => 'Hello.');
      const q = new PipelineQueue(makeDeps({ translate }));
      const a = q.enqueue(clip());
      const b = q.enqueue(clip());
      await flush();
      const later = state().byId[b];
      translate.mockClear();
      translate.mockImplementationOnce(() => pending.promise);

      q.edit(a, '  지민 님,\n안녕하세요. ');
      expect(state().byId[a]).toMatchObject({
        sourceText: '지민 님, 안녕하세요.',
        translation: '',
        status: 'translating',
      });
      pending.resolve('Hello, Jimin.');
      await flush();
      expect(state().byId[a]).toMatchObject({ status: 'done', translation: 'Hello, Jimin.' });
      expect(translate).toHaveBeenCalledTimes(1);
      expect(state().byId[b]).toBe(later);
    });

    it('drops a translation of the old text that is still running', async () => {
      const old = deferred<string>();
      const translate = vi
        .fn<Translate>()
        .mockImplementationOnce(() => old.promise)
        .mockResolvedValueOnce('New.');
      const q = new PipelineQueue(makeDeps({ translate }));
      const id = q.enqueue(clip());
      await flush();
      q.edit(id, '새 문장.');
      await flush();
      old.resolve(''); // would be tried again as untranslated, clearing the line
      await flush();
      expect(state().byId[id]).toMatchObject({ status: 'done', translation: 'New.' });
    });

    it('keeps the new text when the translation fails, and can retry it', async () => {
      const translate = vi.fn<Translate>(async () => 'Hello.');
      const q = new PipelineQueue(makeDeps({ translate }));
      const id = q.enqueue(clip());
      await flush();
      translate.mockRejectedValueOnce(new ApiError(400, 'bad_request', 'No.'));
      q.edit(id, '새 문장.');
      await flush();
      expect(state().byId[id]).toMatchObject({ status: 'error', sourceText: '새 문장.' });
      q.retry(id);
      await flush();
      expect(state().byId[id]).toMatchObject({ status: 'done', sourceText: '새 문장.' });
      expect(translate.mock.lastCall![0].text).toBe('새 문장.');
    });

    it('follows the typed language in auto mode, but not in a one-way session', async () => {
      const q = new PipelineQueue(makeDeps({ transcribe: async () => tr('Annyeong.', 'en') }));
      const id = q.enqueue(clip());
      await flush();
      expect(state().byId[id]).toMatchObject({ sourceLang: 'en', targetLang: 'ko' });
      q.edit(id, '안녕.');
      expect(state().byId[id]).toMatchObject({ sourceLang: 'ko', targetLang: 'en' });
      await flush();
      state().setMode({ source: 'ko', target: 'en' });
      q.edit(id, 'Hi there.');
      expect(state().byId[id]).toMatchObject({ sourceLang: 'ko', targetLang: 'en' });
    });

    it('ignores blank or unchanged text', async () => {
      const deps = makeDeps();
      const q = new PipelineQueue(deps);
      const id = q.enqueue(clip());
      await flush();
      const before = state().byId[id];
      q.edit(id, '  ');
      q.edit(id, ' 안녕하세요. ');
      expect(state().byId[id]).toBe(before);
      expect(deps.translate).toHaveBeenCalledTimes(1);
    });

    it('marks an existing summary as outdated', async () => {
      const q = new PipelineQueue(makeDeps());
      const id = q.enqueue(clip());
      await flush();
      q.edit(id, '하나.');
      expect(state().session?.summaryOutdated).toBeUndefined(); // nothing to be outdated
      state().setSummary('Summary', 'en');
      q.edit(id, '둘.');
      expect(state().session?.summaryOutdated).toBe(true);
      state().setSummary('New summary', 'en');
      expect(state().session?.summaryOutdated).toBeUndefined();
    });
  });
});
