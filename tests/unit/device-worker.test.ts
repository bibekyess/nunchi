import { afterEach, expect, it, vi } from 'vitest';

const areModelsSaved = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@huggingface/transformers', () => ({ env: { backends: { onnx: {} } } }));
vi.mock('@/lib/device/cohere', () => ({
  loadCohere: async () => ({ transcribe: async () => [] }),
}));
vi.mock('@/lib/device/hy-mt3', () => ({ loadHyMt3: async () => ({ generate: async () => '' }) }));
vi.mock('@/lib/device/storage', async (original) => ({
  ...(await original<typeof import('@/lib/device/storage')>()),
  areModelsSaved,
}));

afterEach(() => vi.unstubAllGlobals());

it('is ready only when every model file was saved', async () => {
  const postMessage = vi.fn();
  const self = { postMessage, onmessage: vi.fn() };
  vi.stubGlobal('self', self);
  await import('@/lib/device/worker');
  const load = () => self.onmessage({ data: { type: 'load', captions: 'nano' } });

  await load();
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'ready' });

  areModelsSaved.mockResolvedValue(false);
  await load();
  expect(postMessage).toHaveBeenLastCalledWith({
    type: 'load-error',
    message: expect.stringContaining("Couldn't save the models"),
  });
});
