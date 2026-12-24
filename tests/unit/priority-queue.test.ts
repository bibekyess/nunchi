import { expect, it } from 'vitest';
import { PriorityQueue } from '@/lib/util/priority-queue';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

it('runs one task at a time: lowest number first, then in order', async () => {
  const queue = new PriorityQueue();
  const order: string[] = [];
  const gate = deferred();
  const task = (name: string) => async () => void order.push(name);
  const all = [
    queue.run(2, async () => {
      order.push('running');
      await gate.promise;
      order.push('finished');
    }),
    queue.run(2, task('summary')),
    queue.run(1, task('translation 1')),
    queue.run(1, task('translation 2')),
    queue.run(0, task('caption')),
  ];
  gate.resolve();
  await Promise.all(all);
  expect(order).toEqual([
    'running',
    'finished',
    'caption',
    'translation 1',
    'translation 2',
    'summary',
  ]);
});

it('drops a waiting task when it is aborted, and goes on after a failure', async () => {
  const queue = new PriorityQueue();
  const gate = deferred();
  const abort = new AbortController();
  const failing = queue.run(0, async () => {
    await gate.promise;
    throw new Error('broken');
  });
  const dropped = queue.run(0, async () => 'never', abort.signal);
  const next = queue.run(0, async () => 'next');
  abort.abort();
  gate.resolve();
  await expect(failing).rejects.toThrow('broken');
  await expect(dropped).rejects.toMatchObject({ name: 'AbortError' });
  await expect(next).resolves.toBe('next');
  await expect(queue.run(0, async () => 'idle again')).resolves.toBe('idle again');
});
