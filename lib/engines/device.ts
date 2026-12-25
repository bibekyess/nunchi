// Models running in this browser. The On-device switch gives them every task at once.
import { samplesToMs } from '@/lib/audio/wav';
import type { ChatModel } from '@/lib/core/models';
import {
  startSummary,
  SUMMARY_MAX_CHARS,
  SUMMARY_TOO_LONG_MESSAGE,
  summaryLines,
  transcriptChars,
} from '@/lib/core/summarize';
import type { DeviceLang } from '@/lib/device/protocol';
import { hearClip } from '@/lib/device/hear';
import { generate, PRIORITY, useDeviceModels } from '@/lib/device/runtime';
import { areModelsSaved } from '@/lib/device/storage';
import {
  correctTranslation,
  maxTranslationTokens,
  translationMessages,
} from '@/lib/device/translate';
import { EngineError } from '@/lib/errors';
import { langName, type Lang } from '@/lib/languages';
import { getOnDevice } from '@/lib/settings/on-device';
import type {
  EngineProvider,
  EngineStatus,
  SpeechEngine,
  SummaryEngine,
  TranslateEngine,
} from './types';

/** Transcript text summarized in one go: a laptop GPU has far less room than the server. */
const SUMMARY_CHUNK_CHARS = 6000;

async function status(): Promise<EngineStatus> {
  const models = useDeviceModels.getState();
  if (models.state === 'loading') {
    return { state: 'unavailable', reason: `Loading models ${models.percent}%` };
  }
  if (models.state === 'failed') return { state: 'error', reason: models.reason };
  const usable = models.state === 'ready' || (await areModelsSaved(getOnDevice().captions));
  return usable ? { state: 'ready' } : { state: 'unavailable', reason: 'Models not downloaded' };
}

const base = { id: 'device', needsNetwork: false, status } as const;

/** The models could try other languages, but nobody has checked how well. */
function requireSupported(lang: Lang): DeviceLang {
  if (lang === 'ko' || lang === 'en') return lang;
  throw new EngineError(
    'unavailable',
    `On-device processing doesn't support ${langName(lang)}. Pick another direction in the language menu.`,
    { engine: 'device' },
  );
}

const speech: SpeechEngine = {
  ...base,
  async transcribe(audio, { language, hint, signal }) {
    const spoken = language === 'auto' ? language : requireSupported(language);
    const heard = await hearClip(audio, spoken, hint, signal);
    // No segments: the model gives no word timings, so lines are never rejoined.
    return { ...heard, durationMs: samplesToMs(audio.length), segments: [] };
  },
};

const translate: TranslateEngine = {
  ...base,
  async translate({ text, sourceLang, targetLang, glossary }, onDelta, signal) {
    const from = requireSupported(sourceLang);
    requireSupported(targetLang);
    const job = {
      messages: translationMessages(text, from, glossary),
      maxTokens: maxTranslationTokens(text),
      oneLine: true,
    };
    const translation = await generate(job, PRIORITY.translation, onDelta, signal);
    return correctTranslation(text, translation, from);
  },
};

const chat: ChatModel = {
  complete: (messages, { maxTokens, signal }) =>
    generate({ messages, maxTokens }, PRIORITY.summary, () => {}, signal),
  async stream(messages, { maxTokens, signal }) {
    const abort = new AbortController();
    const signals = AbortSignal.any([abort.signal, ...(signal ? [signal] : [])]);
    const deltas = new ReadableStream<string>({
      start(controller) {
        generate(
          { messages, maxTokens },
          PRIORITY.summary,
          (delta) => !signals.aborted && controller.enqueue(delta),
          signals,
        ).then(
          () => controller.close(),
          (err) => controller.error(err),
        );
      },
      cancel: () => abort.abort(),
    });
    return Object.assign(deltas, { abort: () => abort.abort() });
  },
};

const summary: SummaryEngine = {
  ...base,
  async summarize(request, onDelta, signal) {
    if (transcriptChars(request.utterances) > SUMMARY_MAX_CHARS) {
      throw new EngineError('bad_request', SUMMARY_TOO_LONG_MESSAGE, { engine: 'device' });
    }
    const run = await startSummary(chat, request, summaryLines(request.utterances), {
      signal,
      chunkChars: SUMMARY_CHUNK_CHARS,
    });
    let full = '';
    for await (const piece of run.text) {
      full += piece;
      onDelta(piece);
    }
    return full;
  },
};

export const deviceProvider: EngineProvider = {
  id: 'device',
  label: 'On-device',
  speech: () => speech,
  translate: () => translate,
  summary: () => summary,
};
