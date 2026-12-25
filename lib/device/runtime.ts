// The page's side of the on-device models: starts and stops their worker, and hands it one job at
// a time, since everything shares one GPU.
import { create } from 'zustand';
import { EngineError } from '@/lib/errors';
import { getOnDevice } from '@/lib/settings/on-device';
import { PriorityQueue } from '@/lib/util/priority-queue';
import { downloadBytes, type CaptionModel } from './models';
import type {
  DeviceEvent,
  DeviceJob,
  DeviceRequest,
  GenerateJob,
  TranscribeJob,
  Transcript,
} from './protocol';
import { areModelsSaved, deleteModels, prepareStorage } from './storage';

export type DeviceModels =
  | { state: 'off' }
  /** Downloading, or reading saved files. */
  | { state: 'loading'; percent: number }
  | { state: 'ready' }
  | { state: 'failed'; reason: string };

/** What the models are doing, for the UI. */
export const useDeviceModels = create<DeviceModels>()(() => ({ state: 'off' }));

const setState = (models: DeviceModels) => useDeviceModels.setState(models, true);

/** Who goes first when jobs wait. Captions never wait behind anything but the job running now. */
export const PRIORITY = { captions: 0, translation: 1, summary: 2 } as const;
type Priority = (typeof PRIORITY)[keyof typeof PRIORITY];

interface PendingJob {
  onDelta: (delta: string) => void;
  resolve: (result: Transcript[] | string) => void;
  reject: (err: Error) => void;
}

/** One worker and its models, until they are unloaded or fail. */
interface Runtime {
  captions: CaptionModel;
  worker: Worker | null;
  ready: Promise<void>;
  /** Ends everything that waits on this worker. */
  close: (err: Error) => void;
  jobs: Map<number, PendingJob>;
}

let current: Runtime | null = null;
let nextId = 1;
const queue = new PriorityQueue();

const failure = (message: string, retryable = false) =>
  new EngineError('unavailable', message, { engine: 'device', retryable });

const TURNED_OFF = 'On-device processing was turned off.';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function stop(runtime: Runtime, err: Error, next: DeviceModels) {
  runtime.worker?.terminate();
  runtime.close(err);
  for (const job of runtime.jobs.values()) job.reject(err);
  runtime.jobs.clear();
  if (current !== runtime) return;
  current = null;
  setState(next);
}

const fail = (runtime: Runtime, reason: string) =>
  stop(runtime, failure(`On-device processing failed: ${reason}`, true), {
    state: 'failed',
    reason,
  });

/** Loads the models, downloading whatever isn't saved yet. Resolves when they can take work. */
export function loadModels(captions: CaptionModel): Promise<void> {
  if (current?.captions === captions) return current.ready;
  unloadModels();

  let resolve!: () => void;
  let close!: (err: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolve = res;
    close = rej;
  });
  ready.catch(() => {}); // the state reports it; callers that wait see it too
  const runtime: Runtime = { captions, worker: null, ready, close, jobs: new Map() };
  current = runtime;
  setState({ state: 'loading', percent: 0 });

  void (async () => {
    await prepareStorage(captions);
    if (current !== runtime) return;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    runtime.worker = worker;
    worker.onerror = (e) => fail(runtime, e.message || 'the models could not start.');
    worker.onmessage = ({ data }: MessageEvent<DeviceEvent>) => {
      if (data.type === 'progress') {
        const percent = Math.min(
          99,
          Math.floor((data.loadedBytes / downloadBytes(captions)) * 100),
        );
        const shown = useDeviceModels.getState();
        // Progress comes with every chunk; only a new percentage is worth a render.
        if (shown.state !== 'loading' || shown.percent !== percent) {
          setState({ state: 'loading', percent });
        }
      } else if (data.type === 'ready') {
        setState({ state: 'ready' });
        resolve();
      } else if (data.type === 'load-error') fail(runtime, data.message);
      else onJobEvent(runtime, data);
    };
    worker.postMessage({ type: 'load', captions } satisfies DeviceRequest);
  })().catch((err) => fail(runtime, messageOf(err)));

  return ready;
}

type JobEvent = Extract<DeviceEvent, { id: number }>;

function onJobEvent(runtime: Runtime, event: JobEvent) {
  const job = runtime.jobs.get(event.id);
  if (!job) return;
  if (event.type === 'delta') return job.onDelta(event.delta);
  // After an error the GPU may be gone for good, so the next job starts over with a new worker.
  if (event.type === 'error') return fail(runtime, event.message);
  runtime.jobs.delete(event.id);
  job.resolve(event.result);
}

/** Frees the GPU memory. The files stay saved. */
export function unloadModels() {
  if (current) stop(current, failure(TURNED_OFF), { state: 'off' });
  else setState({ state: 'off' });
}

export async function removeModels() {
  unloadModels();
  await deleteModels();
  // Again: a waiting line may have started loading, and whoever looks for the files must look now.
  unloadModels();
}

/**
 * Loads saved models if they aren't loaded yet. Never starts a download, which only a click may do,
 * and never loads them for lines still waiting when On-device was switched off.
 */
export async function ensureModels(): Promise<Runtime> {
  if (!current) {
    const { captions } = getOnDevice();
    const saved = await areModelsSaved(captions);
    if (!current && !getOnDevice().on) throw failure(TURNED_OFF);
    if (!saved) {
      throw failure("The on-device models aren't downloaded. Get them in Processing settings.");
    }
    if (!current) void loadModels(captions);
  }
  const runtime = current!;
  await runtime.ready;
  return runtime;
}

function runJob(
  job: DeviceJob,
  priority: Priority,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
): Promise<Transcript[] | string> {
  return queue.run(
    priority,
    async () => {
      const { worker, jobs } = await ensureModels();
      signal?.throwIfAborted();
      const id = nextId++;
      const send = (request: DeviceRequest) => worker!.postMessage(request);
      const cancel = () => send({ type: 'cancel', id });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const result = await new Promise<Transcript[] | string>((resolve, reject) => {
          jobs.set(id, { onDelta, resolve, reject });
          send({ type: 'run', id, job });
        });
        signal?.throwIfAborted();
        return result;
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    signal,
  );
}

export const transcribe = (job: Omit<TranscribeJob, 'type'>, signal?: AbortSignal) =>
  runJob({ type: 'transcribe', ...job }, PRIORITY.captions, () => {}, signal) as Promise<
    Transcript[]
  >;

export const generate = (
  job: Omit<GenerateJob, 'type'>,
  priority: Priority,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
) => runJob({ type: 'generate', ...job }, priority, onDelta, signal) as Promise<string>;
