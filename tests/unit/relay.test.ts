import { beforeEach, describe, expect, it } from 'vitest';
import {
  READABLE_MS,
  MAX_LIVE_MS,
  liveEventSchema,
  type LiveEvent,
  type LiveLine,
  type PublishBody,
} from '@/lib/live/contract';
import { codeOf, Relay, RELAY_LIMITS, type RelayLimits } from '@/lib/server/relay';

let now = 1_000_000;
let n = 0;
beforeEach(() => {
  now = 1_000_000;
  n = 0;
});

const make = (limits: Partial<RelayLimits> = {}) =>
  new Relay({ ...RELAY_LIMITS, ...limits }, () => now);

const line = (seq: number, over: Partial<LiveLine> = {}): LiveLine => ({
  id: `u${seq}`,
  seq,
  durationMs: 900,
  status: 'done',
  sourceLang: 'ko',
  targetLang: 'en',
  sourceText: `원문 ${seq}`,
  translation: `line ${seq}`,
  ...over,
});

const body = (over: Partial<PublishBody> = {}): PublishBody => ({
  n: ++n,
  title: 'Weekly',
  mode: { source: 'auto', target: 'en' },
  status: 'listening',
  liveDraft: '',
  lines: [],
  ...over,
});

function open(relay: Relay, lines: LiveLine[] = []) {
  const started = relay.start();
  if ('error' in started) throw new Error(started.error);
  relay.publish(started.hostKey, body({ lines, syncBegin: true, syncEnd: true }));
  return started;
}

/** Reads events as they come; `next()` gives the following one, or null at the end. */
function reader(stream: ReturnType<Relay['watch']>) {
  if ('error' in stream) throw new Error(stream.error);
  const r = stream.getReader();
  return {
    cancel: () => r.cancel(),
    async next(): Promise<LiveEvent | null> {
      const { done, value } = await r.read();
      if (done) return null;
      return liveEventSchema.parse(JSON.parse(new TextDecoder().decode(value).slice(6)));
    },
  };
}

describe('Relay', () => {
  it('gives late joiners everything so far, then only what changes', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(1), line(0)]);
    const viewer = reader(relay.watch(code));
    const first = await viewer.next();
    expect(first).toMatchObject({ type: 'snapshot', meta: { title: 'Weekly' } });
    expect(first?.type === 'snapshot' && first.lines.map((l) => l.seq)).toEqual([0, 1]);

    // Line 1 is sent again unchanged: viewers don't hear about it.
    relay.publish(hostKey, body({ lines: [line(1), line(2)], liveDraft: '안녕' }));
    expect(await viewer.next()).toEqual({ type: 'update', lines: [line(2)], liveDraft: '안녕' });
  });

  it('never tells viewers the host key, and the code follows from the key only one way', () => {
    const { hostKey, code } = open(make());
    expect(codeOf(hostKey)).toBe(code);
    expect(code).not.toContain(hostKey.slice(0, 8));
    expect(code).toHaveLength(22);
  });

  it('drops the text of a line judged not to be speech', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(0)]);
    const viewer = reader(relay.watch(code));
    await viewer.next();
    relay.publish(hostKey, body({ lines: [line(0, { status: 'skipped' })] }));
    expect(await viewer.next()).toEqual({
      type: 'update',
      lines: [{ id: 'u0', seq: 0, durationMs: 900, status: 'skipped' }],
    });
  });

  it('ignores an update that arrives after a newer one', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(0)]);
    const late = body({ lines: [line(0, { translation: 'old' })] });
    relay.publish(hostKey, body({ lines: [line(0, { translation: 'new' })] }));
    expect(relay.publish(hostKey, late)).toEqual({ viewers: 0, accepted: false, n: late.n + 1 });
    const first = await reader(relay.watch(code)).next();
    expect(first?.type === 'snapshot' && first.lines[0].translation).toBe('new');
  });

  it('a full sync removes lines the host no longer has, even over several updates', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(0), line(1), line(2)]);
    const viewer = reader(relay.watch(code));
    await viewer.next();
    relay.publish(hostKey, body({ lines: [line(0)], syncBegin: true }));
    relay.publish(hostKey, body({ lines: [line(2)], syncEnd: true }));
    expect(await viewer.next()).toEqual({ type: 'update', removed: ['u1'] });
  });

  it('stop sharing ends access at once and the code cannot come back', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(0)]);
    const viewer = reader(relay.watch(code));
    await viewer.next();
    expect(relay.stop(hostKey)).toBe(true);
    expect(await viewer.next()).toEqual({ type: 'gone', reason: 'stopped' });
    expect(await viewer.next()).toBeNull();
    expect(relay.watch(code)).toEqual({ error: 'gone' });
    expect(relay.publish(hostKey, body())).toEqual({ error: 'gone' });
    expect(relay.start(hostKey)).toEqual({ error: 'gone' });
  });

  it('a stop after a restart still closes the link for good', () => {
    const { hostKey, code } = open(make());
    const restarted = make();
    expect(restarted.stop(hostKey)).toBe(false);
    expect(restarted.start(hostKey)).toEqual({ error: 'gone' });
    expect(restarted.watch(code)).toEqual({ error: 'gone' });
  });

  it('shows what arrived when the host leaves before sending everything', async () => {
    const { hostKey } = open(make());
    {
      const relay = make();
      const { code } = relay.start(hostKey) as { code: string };
      relay.publish(hostKey, body({ lines: [line(0)], syncBegin: true }));
      expect(relay.watch(code)).toEqual({ error: 'not_found' });
      relay.publish(hostKey, body({ lines: [line(1)], away: true }));
      expect(await reader(relay.watch(code)).next()).toMatchObject({
        lines: [{ seq: 0 }, { seq: 1 }],
      });
    }
  });

  it('stays readable for an hour after the end; later updates do not extend it', async () => {
    const relay = make();
    const { hostKey, code } = open(relay, [line(0)]);
    relay.publish(hostKey, body({ status: 'ended', endedMsAgo: 0 }));
    now += READABLE_MS - 1_000;
    relay.publish(hostKey, body({ status: 'ended', endedMsAgo: 0, summary: '## Overview' }));
    const viewer = reader(relay.watch(code));
    expect(await viewer.next()).toMatchObject({
      summary: '## Overview',
      meta: { status: 'ended', readableMs: 1_000 },
    });
    now += 1_000;
    relay.sweep();
    expect(await viewer.next()).toMatchObject({ type: 'gone', reason: 'expired' });
    expect(relay.watch(code)).toEqual({ error: 'gone' });
  });

  it('recording again after the end keeps the link alive', () => {
    const relay = make();
    const { hostKey, code } = open(relay);
    relay.publish(hostKey, body({ status: 'ended', endedMsAgo: 0 }));
    now += READABLE_MS - 1;
    relay.publish(hostKey, body({ status: 'listening' }));
    now += 1_000;
    expect(relay.watch(code)).toBeInstanceOf(ReadableStream);
  });

  it('forgets a session whose host vanished, and caps how long one can run', () => {
    const relay = make();
    const lost = open(relay);
    now += READABLE_MS;
    expect(relay.watch(lost.code)).toEqual({ error: 'gone' });
    const long = open(relay);
    for (let t = 0; t < MAX_LIVE_MS; t += READABLE_MS / 2) {
      relay.publish(long.hostKey, body());
      now += READABLE_MS / 2;
    }
    expect(relay.publish(long.hostKey, body())).toEqual({ error: 'gone' });
  });

  it('tells viewers when the host leaves or goes silent, and when it is back', async () => {
    const relay = make();
    const { hostKey, code } = open(relay);
    const viewer = reader(relay.watch(code));
    await viewer.next();
    now += 31_000;
    relay.sweep();
    expect(await viewer.next()).toMatchObject({ meta: { hostAway: true } });
    relay.publish(hostKey, body());
    expect(await viewer.next()).toMatchObject({ meta: { hostAway: false } });
    relay.publish(hostKey, body({ away: true }));
    expect(await viewer.next()).toMatchObject({ meta: { hostAway: true } });
  });

  it('after a restart the same link waits until the host has sent everything', async () => {
    const before = make();
    const { hostKey, code } = open(before);
    const relay = make();
    expect(relay.watch(code)).toEqual({ error: 'not_found' });
    expect(relay.start(hostKey)).toEqual({ hostKey, code });
    relay.publish(hostKey, body({ lines: [line(0)], syncBegin: true }));
    expect(relay.watch(code)).toEqual({ error: 'not_found' });
    relay.publish(hostKey, body({ lines: [line(1)], syncEnd: true }));
    const first = await reader(relay.watch(code)).next();
    expect(first?.type === 'snapshot' && first.lines).toHaveLength(2);
  });

  it('drops the oldest lines of a transcript that got too long', async () => {
    const relay = make({ lines: 2 });
    const { code } = open(relay, [line(0), line(1), line(2)]);
    const first = await reader(relay.watch(code)).next();
    expect(first?.type === 'snapshot' && first.lines.map((l) => l.seq)).toEqual([1, 2]);
    expect(first).toMatchObject({ meta: { trimmed: true } });
  });

  it('limits sessions and viewers, and frees a place when a viewer leaves', async () => {
    const relay = make({ sessions: 1, viewersPerSession: 1 });
    const { hostKey, code } = open(relay);
    expect(relay.start()).toEqual({ error: 'full' });
    const viewer = reader(relay.watch(code));
    expect(relay.publish(hostKey, body())).toMatchObject({ viewers: 1 });
    expect(relay.watch(code)).toEqual({ error: 'full' });
    await viewer.cancel();
    const gone = new AbortController();
    expect(relay.watch(code, gone.signal)).toBeInstanceOf(ReadableStream);
    gone.abort();
    expect(relay.publish(hostKey, body())).toMatchObject({ viewers: 0 });
  });

  it('cuts off a viewer who stops reading', () => {
    const relay = make({ viewerBacklog: 2_000 });
    const { hostKey, code } = open(relay);
    relay.watch(code);
    for (let i = 0; i < 30; i++) relay.publish(hostKey, body({ lines: [line(i)] }));
    expect(relay.publish(hostKey, body())).toMatchObject({ viewers: 0 });
  });
});
