import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeviceEvent, DeviceRequest } from '@/lib/device/protocol';

const storage = vi.hoisted(() => ({
  prepareStorage: vi.fn(async () => {}),
  areModelsSaved: vi.fn(async () => true),
  deleteModels: vi.fn(async () => true),
}));
vi.mock('@/lib/device/storage', () => storage);

const {
  ensureModels,
  generate,
  loadModels,
  PRIORITY,
  removeModels,
  transcribe,
  unloadModels,
  useDeviceModels,
} = await import('@/lib/device/runtime');
const { saveOnDevice } = await import('@/lib/settings/on-device');

/** Stands in for the worker; tests answer its requests by hand. */
class FakeWorker {
  static all: FakeWorker[] = [];
  requests: DeviceRequest[] = [];
  terminated = false;
  onmessage: ((e: { data: DeviceEvent }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(request: DeviceRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data: DeviceEvent) {
    this.onmessage?.({ data });
  }
  /** Ids of the jobs received so far. */
  get jobs() {
    return this.requests.flatMap((r) => (r.type === 'run' ? [r.id] : []));
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const clip = { audio: new Float32Array(16), langs: ['auto' as const] };
const line = { messages: [], maxTokens: 10 };

async function loaded() {
  void loadModels('nano');
  await flush();
  const worker = FakeWorker.all.at(-1)!;
  worker.emit({ type: 'ready' });
  return worker;
}

beforeEach(() => {
  FakeWorker.all = [];
  saveOnDevice({ on: true, captions: 'nano' });
  vi.stubGlobal('Worker', FakeWorker);
  storage.areModelsSaved.mockResolvedValue(true);
  storage.prepareStorage.mockResolvedValue(undefined);
});
afterEach(() => {
  unloadModels();
  vi.unstubAllGlobals();
});

it('reports loading, then ready, and starts one worker however often it is asked', async () => {
  const first = loadModels('nano');
  void loadModels('nano');
  await flush();
  expect(FakeWorker.all).toHaveLength(1);
  const [worker] = FakeWorker.all;
  expect(worker.requests).toEqual([{ type: 'load', captions: 'nano' }]);
  worker.emit({ type: 'progress', loadedBytes: 688_000_000 });
  expect(useDeviceModels.getState()).toEqual({ state: 'loading', percent: 50 });
  worker.emit({ type: 'ready' });
  await first;
  expect(useDeviceModels.getState()).toEqual({ state: 'ready' });
});

it('reports progress once per percent', async () => {
  void loadModels('nano');
  await flush();
  const changed = vi.fn();
  const stop = useDeviceModels.subscribe(changed);
  for (const loadedBytes of [1, 2, 3, 20_000_000]) {
    FakeWorker.all[0].emit({ type: 'progress', loadedBytes });
  }
  stop();
  expect(changed).toHaveBeenCalledTimes(1);
});

it('deleting the models leaves nothing loading, even with jobs waiting', async () => {
  await loaded();
  const settled = Promise.allSettled([transcribe(clip), transcribe(clip)]);
  await flush();
  storage.deleteModels.mockImplementationOnce(async () => {
    await flush(); // the waiting job looks before the files are gone
    storage.areModelsSaved.mockResolvedValue(false);
    return true;
  });
  await removeModels();
  await settled;
  expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
  expect(useDeviceModels.getState()).toEqual({ state: 'off' });
});

it('loads saved models for a job, but never downloads for one', async () => {
  storage.areModelsSaved.mockResolvedValue(false);
  await expect(transcribe(clip)).rejects.toThrow(/aren't downloaded/);
  expect(FakeWorker.all).toHaveLength(0);

  storage.areModelsSaved.mockResolvedValue(true);
  ensureModels().catch(() => {}); // turned off again after the test
  await flush();
  expect(FakeWorker.all).toHaveLength(1);
});

it('sends one job at a time, captions first, and streams text', async () => {
  const worker = await loaded();
  const deltas: string[] = [];
  const summary = generate(line, PRIORITY.summary, (d) => deltas.push(d));
  const translation = generate(line, PRIORITY.translation, () => {});
  const caption = transcribe(clip);
  await flush();
  expect(worker.jobs).toHaveLength(1);
  worker.emit({ type: 'delta', id: worker.jobs[0], delta: 'Hi' });
  worker.emit({ type: 'done', id: worker.jobs[0], result: 'Hi' });
  await expect(summary).resolves.toBe('Hi');
  expect(deltas).toEqual(['Hi']);

  await flush();
  expect(worker.requests.at(-1)).toMatchObject({ type: 'run', job: { type: 'transcribe' } });
  worker.emit({ type: 'done', id: worker.jobs[1], result: [] });
  await caption;
  await flush();
  worker.emit({ type: 'done', id: worker.jobs[2], result: 'done' });
  await expect(translation).resolves.toBe('done');
});

it('cancels a running job, and waits for the GPU before the next one', async () => {
  const worker = await loaded();
  const abort = new AbortController();
  const cancelled = generate(line, PRIORITY.summary, () => {}, abort.signal);
  const next = transcribe(clip);
  await flush();
  abort.abort();
  await flush();
  expect(worker.requests.at(-1)).toEqual({ type: 'cancel', id: worker.jobs[0] });
  expect(worker.jobs).toHaveLength(1);
  worker.emit({ type: 'done', id: worker.jobs[0], result: 'par' });
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  await flush();
  worker.emit({ type: 'done', id: worker.jobs[1], result: [] });
  await next;
});

it('starts over with a new worker after an error', async () => {
  const worker = await loaded();
  const failed = transcribe(clip);
  await flush();
  worker.emit({ type: 'error', id: worker.jobs[0], message: 'device lost' });
  await expect(failed).rejects.toMatchObject({ kind: 'unavailable', retryable: true });
  expect(worker.terminated).toBe(true);
  expect(useDeviceModels.getState()).toEqual({ state: 'failed', reason: 'device lost' });

  const retried = transcribe(clip);
  await flush();
  const second = FakeWorker.all[1];
  second.emit({ type: 'ready' });
  await flush();
  second.emit({ type: 'done', id: second.jobs[0], result: [] });
  await expect(retried).resolves.toEqual([]);
});

it('fails work in progress when it is turned off', async () => {
  const worker = await loaded();
  const running = transcribe(clip);
  await flush();
  unloadModels();
  await expect(running).rejects.toThrow('turned off');
  expect(worker.terminated).toBe(true);
  expect(useDeviceModels.getState()).toEqual({ state: 'off' });
});

it('does not load the models again for jobs still waiting when it is turned off', async () => {
  await loaded();
  const jobs = [transcribe(clip), transcribe(clip)];
  const settled = Promise.allSettled(jobs);
  await flush();
  saveOnDevice({ on: false, captions: 'nano' });
  unloadModels();
  for (const result of await settled) {
    expect(result).toMatchObject({ status: 'rejected', reason: { retryable: false } });
  }
  expect(FakeWorker.all).toHaveLength(1);
  expect(useDeviceModels.getState()).toEqual({ state: 'off' });
});

it('says why the models could not load', async () => {
  storage.prepareStorage.mockRejectedValue(new Error('No room.'));
  await expect(loadModels('nano')).rejects.toThrow('No room.');
  expect(useDeviceModels.getState()).toEqual({ state: 'failed', reason: 'No room.' });
  expect(FakeWorker.all).toHaveLength(0);
});
