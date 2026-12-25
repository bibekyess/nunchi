import { env } from '@huggingface/transformers';
import { SAMPLE_RATE } from '@/lib/audio/wav';
import { loadCohere, type SpeechToText } from './cohere';
import { loadHyMt3, type TextModel } from './hy-mt3';
import { MODEL_CACHE, ORT_PATH, type CaptionModel } from './models';
import type { DeviceEvent, DeviceJob, DeviceRequest } from './protocol';
import { areModelsSaved, NOT_SAVED } from './storage';

/** Runs the models off the main thread. `runtime.ts` is its only caller. */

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

let models: { speech: SpeechToText; text: TextModel } | null = null;
const running = new Map<number, AbortController>();

async function load(captions: CaptionModel) {
  const files = new Map<string, number>();
  const onBytes = (file: string, loaded: number) => {
    files.set(file, loaded);
    post({ type: 'progress', loadedBytes: [...files.values()].reduce((a, b) => a + b, 0) });
  };
  // One after the other: onnxruntime-web refuses to set up two WebGPU models at once.
  const speech = await loadCohere(captions, onBytes);
  const text = await loadHyMt3(onBytes);
  // transformers.js only logs a warning when it can't save a file.
  if (!(await areModelsSaved(captions))) throw new Error(NOT_SAVED);
  // The GPU programs compile on first use, which made the first line take about 10 s.
  await speech.transcribe({
    type: 'transcribe',
    audio: new Float32Array(SAMPLE_RATE * 2),
    langs: ['ko'],
  });
  const hello = [{ role: 'user' as const, content: 'Translate into English: 안녕하세요.' }];
  await text.generate({ type: 'generate', messages: hello, maxTokens: 8 }, () => {});
  models = { speech, text };
}

async function run(id: number, job: DeviceJob, signal: AbortSignal) {
  if (!models) throw new Error('The models are not loaded.');
  return job.type === 'transcribe'
    ? models.speech.transcribe(job, signal)
    : models.text.generate(job, (delta) => post({ type: 'delta', id, delta }), signal);
}

self.onmessage = async ({ data }: MessageEvent<DeviceRequest>) => {
  if (data.type === 'load') {
    await load(data.captions).then(
      () => post({ type: 'ready' }),
      (err) => post({ type: 'load-error', message: messageOf(err) }),
    );
  } else if (data.type === 'cancel') {
    running.get(data.id)?.abort();
  } else {
    const { id, job } = data;
    const abort = new AbortController();
    running.set(id, abort);
    await run(id, job, abort.signal).then(
      (result) => post({ type: 'done', id, result }),
      (err) => post({ type: 'error', id, message: messageOf(err) }),
    );
    running.delete(id);
  }
};
