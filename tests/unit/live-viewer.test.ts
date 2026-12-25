import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@/lib/live/contract';
import { LiveViewer, MISSING_GRACE_MS, VIEWER_IDLE_MS, type ViewerPhase } from '@/lib/live/viewer';

const SNAPSHOT: LiveEvent = {
  type: 'snapshot',
  meta: {
    title: 'Weekly',
    mode: { source: 'auto', target: 'en' },
    status: 'listening',
    hostAway: false,
    trimmed: false,
  },
  lines: [],
  liveDraft: '',
};

/** Answers one request with these events; stays open unless `end`. */
const sse =
  (events: LiveEvent[], end = false) =>
  () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const e of events) {
            c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
          }
          if (end) c.close();
        },
      }),
    );
const status = (code: number) => () => Response.json({}, { status: code });
const offline = () => {
  throw new TypeError('Failed to fetch');
};

let viewer: LiveViewer;
function watch(...answers: (() => Response)[]) {
  const phases: ViewerPhase[] = [];
  const onEvent = vi.fn();
  // The last answer repeats.
  const fetch = vi.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  viewer = new LiveViewer({
    code: 'c'.repeat(22),
    onEvent,
    onPhase: (p) => phases.push(p),
    fetch,
    random: () => 1,
  });
  return { phases, onEvent, fetch };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  viewer.dispose();
  vi.useRealTimers();
});

describe('LiveViewer', () => {
  it('reconnects after a drop and takes a fresh snapshot', async () => {
    const { phases, onEvent } = watch(sse([SNAPSHOT], true), offline, sse([SNAPSHOT]));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(phases).toEqual(['open', 'reconnecting', 'open']);
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  it('notices a connection that went quiet', async () => {
    const { phases } = watch(sse([SNAPSHOT]), sse([SNAPSHOT]));
    await vi.advanceTimersByTimeAsync(VIEWER_IDLE_MS + 5_000);
    expect(phases).toEqual(['open', 'reconnecting', 'open']);
  });

  it('stops for good when the host stops sharing', async () => {
    const { phases, fetch } = watch(sse([SNAPSHOT, { type: 'gone', reason: 'stopped' }], true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(phases).toEqual(['open', 'stopped']);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('believes an unknown link at once, but gives a watched one time to come back', async () => {
    const fresh = watch(status(404));
    await vi.advanceTimersByTimeAsync(100);
    expect(fresh.phases).toEqual(['missing']);

    const watched = watch(sse([SNAPSHOT], true), status(404));
    await vi.advanceTimersByTimeAsync(MISSING_GRACE_MS / 2);
    expect(watched.phases).toEqual(['open', 'reconnecting']);
    await vi.advanceTimersByTimeAsync(MISSING_GRACE_MS);
    expect(watched.phases.at(-1)).toBe('missing');
  });

  it('gets in once a full session has room', async () => {
    const { phases } = watch(status(503), sse([SNAPSHOT]));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(phases).toEqual(['full', 'open']);
  });

  it('goes quiet after dispose', async () => {
    const { fetch, phases } = watch(offline);
    await vi.advanceTimersByTimeAsync(100);
    viewer.dispose();
    const calls = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(phases).toEqual([]);
  });
});
