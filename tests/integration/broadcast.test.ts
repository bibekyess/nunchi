import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '@/lib/server/env';
import { getRelay } from '@/lib/server/relay';
import { TEST_ENV } from './helpers';

// connection() needs a Next.js request scope; outside one it is irrelevant.
vi.mock('next/server', () => ({ connection: async () => {} }));
const { POST, PUT, DELETE } = await import('@/app/api/broadcast/route');
const { GET } = await import('@/app/api/broadcast/watch/route');

const URL = 'http://app.test/api/broadcast';

beforeEach(() => {
  for (const [k, v] of Object.entries(TEST_ENV)) vi.stubEnv(k, v);
  vi.stubEnv('APP_ACCESS_TOKEN', 'letmein');
  vi.stubEnv('LOG_LEVEL', 'debug');
  vi.stubEnv('LOG_FORMAT', 'json');
  resetEnvCache();
});
afterEach(() => {
  getRelay().reset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const start = (headers: Record<string, string> = { 'x-nunchi-token': 'letmein' }, body = {}) =>
  POST(new Request(URL, { method: 'POST', headers, body: JSON.stringify(body) }));

const publish = (hostKey: string | null, over: object = {}) =>
  PUT(
    new Request(URL, {
      method: 'PUT',
      headers: hostKey ? { 'x-nunchi-host-key': hostKey } : {},
      body: JSON.stringify({
        n: 1,
        title: 'TITLE-TEXT',
        mode: { source: 'auto', target: 'en' },
        status: 'listening',
        liveDraft: '',
        syncBegin: true,
        syncEnd: true,
        lines: [
          { id: 'a', seq: 0, durationMs: 1, status: 'done', sourceText: 'LINE-TEXT', error: 'E' },
        ],
        glossary: [{ term: 'G' }],
        ...over,
      }),
    }),
  );

const watch = (code: string, signal?: AbortSignal) =>
  GET(new Request(`${URL}/watch`, { headers: { 'x-nunchi-live-code': code }, signal }));

describe('/api/broadcast', () => {
  it('needs the passcode to start, only the code to watch, and the key to publish and stop', async () => {
    expect((await start({})).status).toBe(401);
    const { hostKey, code } = await (await start()).json();

    expect((await publish(null)).status).toBe(401);
    expect((await publish(code)).status).toBe(401); // the viewers' code is not a key
    expect((await publish('x'.repeat(43))).status).toBe(404);
    expect(await (await publish(hostKey)).json()).toEqual({ viewers: 0, accepted: true, n: 1 });

    const leave = new AbortController();
    const res = await watch(code, leave.signal);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const { value } = await res.body!.getReader().read();
    const text = new TextDecoder().decode(value);
    expect(JSON.parse(text.slice(6)).lines).toEqual([
      { id: 'a', seq: 0, durationMs: 1, status: 'done', sourceText: 'LINE-TEXT' },
    ]);
    expect(text).not.toContain(hostKey);
    leave.abort();

    const stop = (key: string) =>
      DELETE(new Request(URL, { method: 'DELETE', headers: { 'x-nunchi-host-key': key } }));
    expect((await stop(code)).status).toBe(401);
    expect((await stop(hostKey)).status).toBe(200);
    expect((await watch(code)).status).toBe(410);
    expect((await start(undefined, { hostKey })).status).toBe(410);
  });

  it('answers 404 for unknown and malformed codes', async () => {
    expect((await watch('nope')).status).toBe(404);
    expect((await watch('x'.repeat(22))).status).toBe(404);
  });

  it('refuses oversized and invalid updates', async () => {
    const { hostKey } = await (await start()).json();
    expect((await publish(hostKey, { title: 'x'.repeat(600_000) })).status).toBe(413);
    expect((await publish(hostKey, { status: 'nope' })).status).toBe(400);
  });

  it('logs no text, code or key', async () => {
    const lines: string[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((line) => void lines.push(String(line)));
    }
    const { hostKey, code } = await (await start()).json();
    await publish(hostKey);
    await publish(hostKey, { n: 2, status: 'nope' });
    const leave = new AbortController();
    await watch(code, leave.signal);
    leave.abort();
    await DELETE(new Request(URL, { method: 'DELETE', headers: { 'x-nunchi-host-key': hostKey } }));
    expect(lines.length).toBeGreaterThanOrEqual(5);
    const all = lines.join('\n');
    for (const secret of [hostKey, code, 'LINE-TEXT', 'TITLE-TEXT']) {
      expect(all).not.toContain(secret);
    }
  });
});
