import { describe, expect, it } from 'vitest';
import {
  isFinished,
  labReducer,
  median,
  timingsMarkdown,
  type LabAction,
  type LabLine,
} from '@/lib/device/lab-lines';
import { firstLine, maxTranslationTokens } from '@/lib/device/limits';
import { captionLang } from '@/lib/device/caption-lang';
import { coherePrompt, lastArgmax } from '@/lib/device/cohere-prompt';
import { downloadBytes } from '@/lib/device/models';
import type { DeviceEvent } from '@/lib/device/protocol';
import { checkSupport, storageProblem } from '@/lib/device/support';

const run = (actions: LabAction[]) => actions.reduce(labReducer, [] as LabLine[]);
const at = (time: number, event: DeviceEvent): LabAction => ({ type: 'event', event, at: time });
const add = (id: number, endedAt: number): LabAction => ({
  type: 'add',
  line: { id, audioMs: 4000, endedAt },
});

describe('lab lines', () => {
  it('times each stage from the end of the line and keeps the first word', () => {
    const [line] = run([
      add(1, 1000),
      at(1100, { type: 'start', id: 1 }),
      at(1500, { type: 'caption', id: 1, text: '안녕', done: false }),
      at(1700, { type: 'caption', id: 1, text: '안녕하세요', done: false }),
      at(2000, { type: 'caption', id: 1, text: '안녕하세요.', done: true }),
      at(2300, { type: 'translation', id: 1, text: 'Hello', done: false }),
      at(2400, { type: 'translation', id: 1, text: 'Hello.', done: true }),
    ]);
    expect(line).toMatchObject({
      waitedMs: 100,
      captionFirstMs: 500,
      captionMs: 1000,
      translationFirstMs: 1300,
      translationMs: 1400,
      caption: '안녕하세요.',
      translation: 'Hello.',
    });
    expect(isFinished(line)).toBe(true);
  });

  it('updates only its own line', () => {
    const lines = run([add(1, 0), add(2, 0), at(5, { type: 'start', id: 2 })]);
    expect(lines.map((l) => l.waitedMs)).toEqual([undefined, 5]);
  });

  it('finishes a silent line and a failed one, but not one still translating', () => {
    const silent = run([add(1, 0), at(9, { type: 'caption', id: 1, text: '', done: true })]);
    const failed = run([add(1, 0), at(9, { type: 'line-error', id: 1, message: 'lost' })]);
    const busy = run([add(1, 0), at(9, { type: 'caption', id: 1, text: '네.', done: true })]);
    expect([silent, failed, busy].map(([l]) => isFinished(l))).toEqual([true, true, false]);
    expect(silent[0].captionFirstMs).toBeUndefined();
  });

  it('takes medians, skipping lines without the time', () => {
    expect(median([])).toBeNull();
    expect(median([undefined, 3, 1, 2])).toBe(2);
    expect(median([4, 1])).toBe(2.5);
  });

  it('copies timings without anything that was said', () => {
    const lines = run([
      add(1, 0),
      at(2000, { type: 'caption', id: 1, text: '비밀', done: true }),
      at(2500, { type: 'translation', id: 1, text: 'secret', done: true }),
    ]);
    const text = timingsMarkdown(lines, { gpu: 'intel xe-lpg', captions: 'nano', pauseMs: 600 });
    expect(text).toContain('GPU: intel xe-lpg. Captions: nano. 1 lines, 0 failed.');
    expect(text).toContain('| 1 | 4.0 s | – | 2.0 s | 2.0 s | 2.5 s | 2.5 s |');
    expect(text).not.toMatch(/비밀|secret/);
  });
});

describe('caption prompt', () => {
  it('ends with verbatim and the language', () => {
    expect(coherePrompt('ko')).toEqual([13764, 7, 4, 5, 221, 110]);
    expect(coherePrompt('en').at(-1)).toBe(62);
    expect(coherePrompt('auto').at(-1)).toBe(21);
  });

  it('reads the scores of the last position only', () => {
    expect(lastArgmax([9, 0, 0, 0, 1, 5], 3)).toBe(2);
    expect(lastArgmax([-3, -1, -2], 3)).toBe(1);
  });
});

it('reads the language off the caption, allowing for English words in Korean speech', () => {
  expect(captionLang('Why is it like that?')).toBe('en');
  expect(captionLang('그러면 어떻게 해야 돼?')).toBe('ko');
  expect(captionLang('API 서버 deploy 했어요.')).toBe('ko');
  expect(captionLang('We met at 강남 with the whole team.')).toBe('en');
});

it('keeps only the first line of a translation', () => {
  expect(firstLine('\n네, 좋습니다. \n\nMore natural: 네.')).toBe('네, 좋습니다.');
  expect(firstLine('')).toBe('');
});

it('limits a translation by the length of its line', () => {
  expect(maxTranslationTokens('네.')).toBe(44);
  expect(maxTranslationTokens('가'.repeat(500))).toBe(400);
});

describe('support', () => {
  const nav = (adapter: unknown) =>
    ({ gpu: { requestAdapter: async () => adapter } }) as unknown as Navigator;
  const features = new Set(['shader-f16']);

  it('names the GPU, or says what is missing', async () => {
    const info = { vendor: 'intel', architecture: 'xe-lpg' };
    expect(await checkSupport(nav({ features, info }))).toEqual({ ok: true, gpu: 'intel xe-lpg' });
    const reasons = await Promise.all(
      [
        {} as Navigator,
        nav(null),
        nav({ features, info: { isFallbackAdapter: true } }),
        nav({ features: new Set() }),
      ].map(checkSupport),
    );
    expect(reasons.map((r) => (r.ok ? 'ok' : r.reason))).toEqual([
      expect.stringContaining('no WebGPU'),
      expect.stringContaining('No usable graphics'),
      expect.stringContaining('No usable graphics'),
      expect.stringContaining('shader-f16'),
    ]);
  });

  it('refuses when the browser allows too little storage', async () => {
    const storage = (quota: number) =>
      ({ estimate: async () => ({ quota, usage: 0 }) }) as unknown as StorageManager;
    expect(await storageProblem(downloadBytes('full'), storage(downloadBytes('full')))).toBeNull();
    expect(await storageProblem(downloadBytes('nano'), storage(5e8))).toContain('allows 0.5 GB');
  });
});
