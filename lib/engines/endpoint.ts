// The `endpoint` engine: an OpenAI-compatible server the user entered (Speaches, Ollama,
// LM Studio, vLLM, …), called straight from the browser. URLs and keys never go to the
// app's own /api/*; the shared pipeline logic in lib/core runs here instead of on the server.
import {
  createOpenAICompatible,
  VLLM_NO_THINKING,
  type OpenAICompatibleClient,
} from '@/lib/core/openai-compatible';
import {
  startSummary,
  SUMMARY_MAX_CHARS,
  SUMMARY_TOO_LONG_MESSAGE,
  summaryLines,
  transcriptChars,
} from '@/lib/core/summarize';
import type { SpeechModel } from '@/lib/core/models';
import { NO_DETECTION_HINT_MS, transcribeWithFallback } from '@/lib/core/transcribe';
import { runTranslation } from '@/lib/core/translate';
import { EngineError } from '@/lib/errors';
import { endpointFor, endpointProblem, type EndpointConfig } from '@/lib/settings/engine-settings';
import type {
  EngineProvider,
  EngineStatus,
  EngineTask,
  SpeechEngine,
  SummaryEngine,
  TranslateEngine,
} from './types';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether `baseUrl` points at this machine, so requests work without a connection. */
export function isLoopback(baseUrl: string): boolean {
  try {
    return LOOPBACK.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

const TASK_NAMES: Record<EngineTask, string> = {
  speech: 'speech to text',
  translate: 'translation',
  summary: 'summary',
};

/**
 * The client for one endpoint config: its key, optional header and (for chat) vLLM's
 * no-thinking flag. Used by the engines and by Test connection alike.
 */
export function endpointClient(
  config: EndpointConfig,
  kind: 'speech' | 'chat',
  fetch?: typeof globalThis.fetch,
): OpenAICompatibleClient {
  return createOpenAICompatible({
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey || undefined,
    headers:
      config.headerName && config.headerValue
        ? { [config.headerName]: config.headerValue }
        : undefined,
    extraBody: kind === 'chat' && config.disableThinking ? VLLM_NO_THINKING : undefined,
    engine: 'endpoint',
    fetch,
  });
}

/** Fails fast, without retries, when the task's endpoint isn't filled in. */
function requireComplete(config: EndpointConfig, task: EngineTask) {
  const problem = endpointProblem(config);
  if (problem) {
    throw new EngineError(
      'unavailable',
      `Custom ${TASK_NAMES[task]} isn't set up. ${problem} (Processing settings)`,
      { engine: 'endpoint' },
    );
  }
}

/** Points a refused key at the place to fix it; the app passcode is not involved. */
async function withHints<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof EngineError && err.kind === 'auth') {
      throw new EngineError('auth', `${err.message} Check the API key in Processing settings.`, {
        engine: 'endpoint',
        retryable: false,
      });
    }
    throw err;
  }
}

async function status(
  config: EndpointConfig,
  kind: 'speech' | 'chat',
  signal?: AbortSignal,
): Promise<EngineStatus> {
  if (endpointProblem(config)) return { state: 'not_configured' };
  try {
    await endpointClient(config, kind).listModels({ signal });
    return { state: 'ready' };
  } catch (err) {
    if (err instanceof EngineError && err.kind === 'auth') {
      return { state: 'error', reason: 'The endpoint refused the API key.' };
    }
    return {
      state: 'error',
      reason: err instanceof Error ? err.message : 'The endpoint is not answering.',
    };
  }
}

/**
 * Endpoints (URL and model) seen answering without a language, like Cohere Transcribe. The app's
 * own server has a setting for this; here it is learned from the first auto-detected clip after
 * the page loads.
 */
const noDetection = new Set<string>();

/** The endpoint's speech model, noting whether it reports the language it heard. */
function watchDetection(speech: SpeechModel, key: string): SpeechModel {
  return {
    async transcribe(audio, opts) {
      const result = await speech.transcribe(audio, opts);
      if (!opts?.language && result.text) {
        if (result.language) noDetection.delete(key);
        else noDetection.add(key);
      }
      return result;
    },
  };
}

export function endpointSpeech(config: EndpointConfig): SpeechEngine {
  const key = `${config.baseUrl}\n${config.model}`;
  return {
    id: 'endpoint',
    needsNetwork: !isLoopback(config.baseUrl),
    status: (signal) => status(config, 'speech', signal),
    transcribe: (audio, opts) =>
      withHints(async () => {
        requireComplete(config, 'speech');
        const { result } = await transcribeWithFallback(
          watchDetection(endpointClient(config, 'speech').speech, key),
          audio,
          { ...opts, shortClipHintMs: noDetection.has(key) ? NO_DETECTION_HINT_MS : 0 },
        );
        return result;
      }),
  };
}

export function endpointTranslate(config: EndpointConfig): TranslateEngine {
  return {
    id: 'endpoint',
    needsNetwork: !isLoopback(config.baseUrl),
    status: (signal) => status(config, 'chat', signal),
    translate: (request, onDelta, signal) =>
      withHints(async () => {
        requireComplete(config, 'translate');
        return runTranslation(endpointClient(config, 'chat').chat, request, onDelta, signal);
      }),
  };
}

export function endpointSummary(config: EndpointConfig): SummaryEngine {
  return {
    id: 'endpoint',
    needsNetwork: !isLoopback(config.baseUrl),
    status: (signal) => status(config, 'chat', signal),
    summarize: (request, onDelta, signal) =>
      withHints(async () => {
        requireComplete(config, 'summary');
        // Same cap as the server route: past it, a summary takes too many model calls.
        if (transcriptChars(request.utterances) > SUMMARY_MAX_CHARS) {
          throw new EngineError('bad_request', SUMMARY_TOO_LONG_MESSAGE, { engine: 'endpoint' });
        }
        const lines = summaryLines(request.utterances);
        if (lines.length === 0) {
          throw new EngineError('bad_request', 'The transcript is empty.', { engine: 'endpoint' });
        }
        const run = await startSummary(endpointClient(config, 'chat').chat, request, lines, {
          signal,
        });
        let full = '';
        for await (const piece of run.text) {
          full += piece;
          onDelta(piece);
        }
        return full;
      }),
  };
}

/** Custom endpoints, each task with the endpoint it uses (the summary may borrow translation's). */
export const endpointProvider: EngineProvider = {
  id: 'endpoint',
  label: 'Custom',
  built: true,
  speech: (endpoints) => endpointSpeech(endpointFor(endpoints, 'speech')),
  translate: (endpoints) => endpointTranslate(endpointFor(endpoints, 'translate')),
  summary: (endpoints) => endpointSummary(endpointFor(endpoints, 'summary')),
};
