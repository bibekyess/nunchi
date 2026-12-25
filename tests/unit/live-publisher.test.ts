import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishBody } from '@/lib/live/contract';
import { LiveApiError, type HostApi } from '@/lib/live/host-client';
import {
  FLUSH_MS,
  HEARTBEAT_MS,
  IDLE_END_MS,
  LivePublisher,
  type LiveView,
  type LockRequest,
  type PublisherDeps,
} from '@/lib/live/publisher';
import type { LiveRecord } from '@/lib/live/record';
import { Relay } from '@/lib/server/relay';
import { sessionStore } from '@/lib/session/store';
import type { Utterance } from '@/lib/types';

const STATUS = { not_found: 404, gone: 410, full: 503 } as const;

/** The real relay behind a network that can be cut. */
function network() {
  let relay = new Relay();
  const net = { down: false, startStatus: 0 };
  const sent: PublishBody[] = [];
  const unwrap = <T extends object>(r: T | { error: keyof typeof STATUS }): T => {
    if ('error' in r) throw new LiveApiError(STATUS[r.error], r.error);
    return r;
  };
  const check = () => {
    if (net.down) throw new LiveApiError(0, 'down');
  };
  const api: HostApi = {
    async start(key) {
      check();
      if (net.startStatus) throw new LiveApiError(net.startStatus, 'refused');
      return unwrap(relay.start(key));
    },
    async publish(key, body) {
      check();
      // As over HTTP: undefined fields disappear.
      const copy = JSON.parse(JSON.stringify(body)) as PublishBody;
      sent.push(copy);
      return unwrap(relay.publish(key, copy));
    },
    leave(key, body) {
      const copy = JSON.parse(JSON.stringify(body)) as PublishBody;
      sent.push(copy);
      relay.publish(key, copy);
    },
    async stop(key) {
      check();
      relay.stop(key);
    },
  };
  return {
    net,
    api,
    sent,
    restart: () => (relay = new Relay()),
    /** What a viewer who opens the link now would get. */
    async view(code: string) {
      const stream = relay.watch(code);
      if ('error' in stream) return stream.error;
      const reader = stream.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      return JSON.parse(new TextDecoder().decode(value).slice(6));
    },
  };
}

const utt = (seq: number, over: Partial<Utterance> = {}): Utterance => ({
  id: `u${seq}`,
  sessionId: 's',
  seq,
  startedAt: 0,
  durationMs: 900,
  status: 'done',
  sourceLang: 'ko',
  targetLang: 'en',
  sourceText: `원문 ${seq}`,
  translation: `line ${seq}`,
  ...over,
});

let saved: Record<string, LiveRecord | null>;
let view: LiveView;
let publishers: LivePublisher[];

function publisher(api: HostApi, over: Partial<PublisherDeps> = {}) {
  const p = new LivePublisher({
    sessionId: 's',
    store: sessionStore,
    api,
    records: {
      load: (id) => saved[id] ?? null,
      save: (id, record) => void (saved[id] = record),
    },
    needsConsent: () => false,
    lock: async () => () => {},
    refresh: async () => {},
    onChange: (v) => (view = v),
    ...over,
  });
  publishers.push(p);
  return p;
}

const settle = (ms = FLUSH_MS + 50) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', undefined);
  saved = {};
  publishers = [];
  const s = sessionStore.getState();
  s.hydrateSession(
    {
      id: 's',
      title: 'Weekly',
      createdAt: 1,
      mode: { source: 'auto', target: 'en' },
      glossary: [{ term: 'SECRET-TERM' }],
      meetingContext: 'SECRET-CONTEXT',
      summary: 'SECRET-SUMMARY',
    },
    [utt(0)],
  );
});
afterEach(() => {
  publishers.forEach((p) => p.dispose());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LivePublisher', () => {
  it('sends the transcript so far, then new lines, and nothing private', async () => {
    const { api, sent, view: watch } = network();
    const p = publisher(api);
    await p.goLive();
    await settle();
    expect(view.phase).toBe('live');
    sessionStore.getState().addUtterance(utt(1, { status: 'error', error: 'SECRET-ERROR' }));
    sessionStore.getState().addUtterance(utt(2, { status: 'skipped', sourceText: 'SECRET-JUNK' }));
    await settle();
    const seen = await watch(view.code!);
    expect(seen.lines.map((l: { seq: number }) => l.seq)).toEqual([0, 1, 2]);
    expect(JSON.stringify(sent)).not.toContain('SECRET');
    expect(JSON.stringify(seen)).not.toContain(saved.s!.hostKey);
  });

  it('shares the summary only when asked, as it was at that moment', async () => {
    const { api, view: watch } = network();
    const p = publisher(api);
    await p.goLive();
    await settle();
    expect((await watch(view.code!)).summary).toBeUndefined();
    p.shareSummary('first');
    await settle();
    sessionStore.getState().setSummary('second');
    await settle(HEARTBEAT_MS * 2);
    expect((await watch(view.code!)).summary).toBe('first');
  });

  it('keeps going while the server is down and catches up afterwards', async () => {
    const { api, net, view: watch } = network();
    await publisher(api).goLive();
    await settle();
    net.down = true;
    for (let i = 1; i <= 3; i++) {
      expect(() => sessionStore.getState().addUtterance(utt(i))).not.toThrow();
      await settle(HEARTBEAT_MS);
    }
    expect(view.phase).toBe('reconnecting');
    net.down = false;
    await settle(20_000);
    expect(view.phase).toBe('live');
    expect((await watch(view.code!)).lines).toHaveLength(4);
  });

  it('brings the same link back after a server restart, long transcript and summary included', async () => {
    const { api, restart, view: watch } = network();
    for (let i = 1; i < 450; i++) sessionStore.getState().addUtterance(utt(i));
    const p = publisher(api);
    await p.goLive();
    p.shareSummary('shared');
    await settle(3_000);
    const code = view.code!;
    restart();
    expect(await watch(code)).toBe('not_found');
    await settle(HEARTBEAT_MS + 3_000);
    const seen = await watch(code);
    expect(seen.lines).toHaveLength(450);
    expect(seen.summary).toBe('shared');
    expect(view.code).toBe(code);
  });

  it('asks for the passcode when reopening needs it, then continues', async () => {
    const { api, net, restart } = network();
    const p = publisher(api);
    await p.goLive();
    await settle();
    restart();
    net.startStatus = 401;
    await settle(HEARTBEAT_MS);
    expect(view.phase).toBe('passcode');
    net.startStatus = 0;
    p.wake();
    await settle();
    expect(view.phase).toBe('live');
  });

  it('stopping recording ends it; a reload keeps it ended; listening again revives it', async () => {
    const { api, view: watch } = network();
    const p = publisher(api);
    await p.goLive();
    sessionStore.getState().setRecorder('listening');
    await settle();
    expect((await watch(view.code!)).meta.status).toBe('listening');
    sessionStore.getState().setRecorder('idle');
    await settle();
    expect((await watch(view.code!)).meta.status).toBe('ended');
    const code = view.code!;

    p.dispose();
    expect((await watch(code)).meta.hostAway).toBe(true);
    publisher(api);
    await settle();
    expect(await watch(code)).toMatchObject({ meta: { status: 'ended', hostAway: false } });
    sessionStore.getState().setRecorder('listening');
    await settle();
    expect((await watch(code)).meta.status).toBe('listening');
  });

  it('leaving the page is not the end', async () => {
    const { api, view: watch } = network();
    const p = publisher(api);
    await p.goLive();
    sessionStore.getState().setRecorder('listening');
    await settle();
    const code = view.code!;
    p.dispose();
    sessionStore.getState().setRecorder('idle'); // as the session page does on leaving
    expect((await watch(code)).meta).toMatchObject({ status: 'listening', hostAway: true });
    expect(saved.s).toMatchObject({ code });
  });

  it('retries stop sharing until it worked, also after a reload', async () => {
    const { api, net, view: watch } = network();
    const p = publisher(api);
    await p.goLive();
    await settle();
    const code = view.code!;
    net.down = true;
    p.stop();
    await settle();
    expect(view.phase).toBe('stopping');
    p.dispose();
    publisher(api);
    await settle();
    net.down = false;
    await settle(5_000);
    expect(view.phase).toBe('off');
    expect(saved.s).toBeNull();
    expect(await watch(code)).toBe('gone');
  });

  it('stop during a slow update takes effect right after it', async () => {
    const { api, view: watch } = network();
    let finish = () => {};
    const slow: HostApi = {
      ...api,
      publish: async (key, body) => {
        await new Promise<void>((r) => (finish = r));
        return api.publish(key, body);
      },
    };
    const p = publisher(slow);
    await p.goLive();
    await settle();
    const code = view.code!;
    p.stop();
    finish();
    await settle(50);
    expect(view.phase).toBe('off');
    expect(await watch(code)).toBe('gone');
  });

  it('sends no on-device text without consent, also when the switch is turned on later', async () => {
    let device = true;
    const { api, sent } = network();
    const p = publisher(api, { needsConsent: () => device });
    await p.goLive();
    expect(view.phase).toBe('off');
    device = false;
    await p.goLive();
    await settle();
    expect(view.phase).toBe('live');

    device = true;
    const before = sent.length;
    sessionStore.getState().addUtterance(utt(1));
    p.wake();
    await settle(HEARTBEAT_MS * 2);
    p.leave();
    expect(view.phase).toBe('confirm');
    expect(sent).toHaveLength(before);
    p.confirmDevice();
    await settle();
    expect(view.phase).toBe('live');
    expect(sent.length).toBeGreaterThan(before);
  });

  it('a second tab waits instead of publishing', async () => {
    const { api, sent } = network();
    await publisher(api).goLive();
    await settle();
    const before = sent.length;
    publisher(api, { lock: () => new Promise(() => {}) });
    await settle(1_000);
    expect(view.phase).toBe('elsewhere');
    expect(sent).toHaveLength(before);
  });

  /** A lock whose turn the test decides. */
  function manualLock() {
    const asked: LockRequest[] = [];
    let grant = () => {};
    const lock = (request: LockRequest) => {
      asked.push(request);
      return new Promise<() => void>((resolve) => (grant = () => resolve(() => {})));
    };
    return { lock, asked, grant: () => grant() };
  }

  it('a tab that takes over adds what it missed and removes nothing', async () => {
    const { api, view: watch } = network();
    const first = publisher(api);
    await first.goLive();
    await settle();
    const code = view.code!;
    // The other tab recorded lines 1 and 2; only line 1 was saved in time.
    sessionStore.getState().addUtterance(utt(1));
    sessionStore.getState().addUtterance(utt(2));
    await settle();
    first.dispose();
    const old = sessionStore.getState();
    old.hydrateSession(old.session!, [utt(0)]);

    const turn = manualLock();
    publisher(api, {
      lock: turn.lock,
      refresh: async () => sessionStore.getState().addUtterance(utt(1)),
    });
    await settle(1_000);
    expect(view.phase).toBe('elsewhere');
    turn.grant();
    await settle();
    expect(view.phase).toBe('live');
    expect((await watch(code)).lines).toHaveLength(3);
    expect(sessionStore.getState().ids).toHaveLength(2);
  });

  it('recording in a waiting tab takes over, and the other tab then waits', async () => {
    const { api, sent } = network();
    const turn = manualLock();
    saved.s = { ...(await api.start()), startedAt: Date.now() };
    publisher(api, { lock: turn.lock });
    await settle(1_000);
    sessionStore.getState().setRecorder('listening');
    expect(turn.asked.at(-1)!.steal).toBe(true);
    turn.grant();
    await settle();
    expect(view.phase).toBe('live');

    turn.asked.at(-1)!.onLost();
    expect(view.phase).toBe('elsewhere');
    const before = sent.length;
    await settle(HEARTBEAT_MS * 2);
    expect(sent).toHaveLength(before);
    sessionStore.getState().setRecorder('idle');
  });

  it('a finished transcript ends by itself, so it is deleted an hour later', async () => {
    const { api, view: watch } = network();
    await publisher(api).goLive();
    await settle();
    expect((await watch(view.code!)).meta.status).toBe('waiting');
    await settle(IDLE_END_MS + HEARTBEAT_MS);
    expect((await watch(view.code!)).meta.status).toBe('ended');
  });

  it('says the summary is shared only once the server has it', async () => {
    const { api, net } = network();
    const p = publisher(api);
    await p.goLive();
    await settle();
    net.down = true;
    p.shareSummary('text');
    await settle();
    expect(view).toMatchObject({ summary: 'text', sentSummary: undefined });
    net.down = false;
    await settle(5_000);
    expect(view.sentSummary).toBe('text');
  });

  it('leaving repeats the lines of an update still under way', async () => {
    const { api, view: watch } = network();
    let hang = false;
    const p = publisher({
      ...api,
      publish: (key, body) => (hang ? new Promise(() => {}) : api.publish(key, body)),
    });
    await p.goLive();
    await settle();
    const code = view.code!;
    hang = true;
    sessionStore.getState().addUtterance(utt(1));
    await settle();
    p.leave();
    expect((await watch(code)).lines).toHaveLength(2);
  });

  it('remembers that a session was partly made on the device', () => {
    const { setSessionEngines } = sessionStore.getState();
    setSessionEngines({ speech: 'device', translate: 'device', summary: 'device' });
    setSessionEngines({ speech: 'server', translate: 'server', summary: 'server' });
    expect(sessionStore.getState().session).toMatchObject({
      usedDevice: true,
      engines: { speech: 'server' },
    });
  });

  it('reports a refused start and stays off', async () => {
    const { api, net } = network();
    net.startStatus = 401;
    const p = publisher(api);
    await p.goLive();
    expect(view).toMatchObject({ phase: 'off', notice: 'passcode' });
    net.startStatus = 503;
    await p.goLive();
    expect(view.notice).toEqual({ error: 'refused' });
  });
});
