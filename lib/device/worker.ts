import { env } from '@huggingface/transformers';
import { SAMPLE_RATE } from '@/lib/audio/wav';
import { captionLang } from './caption-lang';
import { loadCohere, type Cohere } from './cohere';
import { MODEL_CACHE, ORT_PATH, type CaptionModel } from './models';
import type { DeviceEvent, DeviceRequest } from './protocol';
import { loadTranslator, type Translator } from './translator';

/** Runs both models off the main thread, one line at a time: they share one GPU. */

const post = (event: DeviceEvent) => self.postMessage(event);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

env.allowLocalModels = false;
env.cacheKey = MODEL_CACHE;
env.useWasmCache = false; // it runs the loader from a blob: URL, which our security policy blocks
const wasm = env.backends.onnx.wasm;
if (wasm) {
  // cohere.ts uses the same onnxruntime-web copy, so this covers both models.
  wasm.wasmPaths = new URL(ORT_PATH, self.location.origin).href;
  wasm.numThreads = 1; // threads need cross-origin isolation, and the work is on the GPU
}

let models: Promise<{ cohere: Cohere; translator: Translator }> | null = null;

function load(captions: CaptionModel) {
  const startedAt = performance.now();
  const files = new Map<string, number>();
  const onBytes = (file: string, loaded: number) => {
    files.set(file, loaded);
    post({ type: 'progress', loadedBytes: [...files.values()].reduce((a, b) => a + b, 0) });
  };
  models = (async () => {
    // One after the other: onnxruntime-web refuses to set up two WebGPU models at once.
    const cohere = await loadCohere(captions, onBytes);
    const translator = await loadTranslator(onBytes);
    // The GPU programs compile on first use, which made the first line take about 10 s.
    await cohere.transcribe(new Float32Array(SAMPLE_RATE * 2), 'ko', () => {});
    await translator.translate('안녕하세요.', 'ko', () => {});
    return { cohere, translator };
  })();
  models.then(
    () => post({ type: 'ready', loadMs: performance.now() - startedAt }),
    (err) => post({ type: 'load-error', message: messageOf(err) }),
  );
}

async function runLine({ id, audio, lang }: Extract<DeviceRequest, { type: 'line' }>) {
  if (!models) throw new Error('The models are not loaded.');
  const { cohere, translator } = await models;
  post({ type: 'start', id });
  const caption = await cohere.transcribe(audio, lang, (text) =>
    post({ type: 'caption', id, text, done: false }),
  );
  post({ type: 'caption', id, text: caption, done: true });
  if (!caption) return;
  const { text, unsure } = await translator.translate(caption, captionLang(caption), (text) =>
    post({ type: 'translation', id, text, done: false }),
  );
  post({ type: 'translation', id, text, unsure, done: true });
}

let queue = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<DeviceRequest>) => {
  if (data.type === 'load') {
    if (!models) load(data.captions);
    return;
  }
  queue = queue.then(() =>
    runLine(data).catch((err) =>
      post({ type: 'line-error', id: data.id, message: messageOf(err) }),
    ),
  );
};
