import { describe, expect, it } from 'vitest';
import {
  isFinished,
  labReducer,
  median,
  timingsMarkdown,
  type LabAction,
  type LabLine,
} from '@/lib/device/lab-lines';
import { digitsForKoreanNumbers } from '@/lib/device/korean-numbers';
import { firstLine, maxTranslationTokens } from '@/lib/device/limits';
import { captionLang } from '@/lib/device/caption-lang';
import { coherePrompt, lastArgmax } from '@/lib/device/cohere-prompt';
import { CAPTION_MODELS, downloadBytes, isOutdated } from '@/lib/device/models';
import type { DeviceEvent } from '@/lib/device/protocol';
import { checkSupport, storageProblem } from '@/lib/device/support';
import { checkWeekdays } from '@/lib/device/weekdays';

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

describe('Korean amounts for the translation model', () => {
  it.each([
    ['이억 오천만 원으로 계약했습니다.', '2억 5000만 원으로 계약했습니다.'],
    ['한 개에 만 오천 원 정도 해요.', '한 개에 1만 5000 원 정도 해요.'],
    ['사용자가 천이백만 명을 넘었습니다.', '사용자가 1200만 명을 넘었습니다.'],
    ['예산이 삼천만 원 정도 부족해서', '예산이 3000만 원 정도 부족해서'],
    ['삼천 원인 것 같다.', '3000 원인 것 같다.'],
    ['이천이십육년에 십오 퍼센트 늘었어요.', '2026년에 15 퍼센트 늘었어요.'],
    ['커피는 만 원이에요.', '커피는 1만 원이에요.'],
  ])('%s', (text, expected) => expect(digitsForKoreanNumbers(text)).toBe(expected));

  it.each([
    '이만 회의를 마치겠습니다.',
    '이만 개발 이야기로 넘어가죠.',
    '구조 원인을 찾았습니다.',
    '일만 원하는 사람은 없어요.',
    '만일 안 되면 천장을 고칩시다.',
    '사천시와 이천시에서 왔어요.',
    '매출이 45억 원, 비용이 3천만 원입니다.',
    '수천만 원이 들었어요.',
    '천만에요. 이 일정은 오전입니다.',
  ])('leaves alone: %s', (text) => expect(digitsForKoreanNumbers(text)).toBe(text));
});

describe('days of the week', () => {
  it('puts back the day that was said, in both directions', () => {
    const ko = '다음 주 화요일 오후 세 시까지 공유드리겠습니다.';
    expect(checkWeekdays(ko, 'I will share it by Wednesday at 3.', 'ko')).toEqual({
      text: 'I will share it by Tuesday at 3.',
      unsure: false,
    });
    expect(checkWeekdays('See you on Friday.', '목요일에 뵙겠습니다.', 'en').text).toBe(
      '금요일에 뵙겠습니다.',
    );
  });

  it('reports what it cannot be sure of, and leaves correct lines alone', () => {
    const moved = '화요일 회의는 수요일로 옮겼습니다.';
    const good = "Tuesday's meeting moved to Wednesday.";
    expect(checkWeekdays(moved, good, 'ko')).toEqual({ text: good, unsure: false });
    expect(checkWeekdays(moved, 'The meeting moved to Wednesday.', 'ko').unsure).toBe(true);
    expect(checkWeekdays('내일 봐요.', 'See you Monday.', 'ko').unsure).toBe(false);
  });
});

it('spots saved files of models no longer used', () => {
  const lfm = 'https://huggingface.co/onnx-community/LFM3-1.7B-ONNX/resolve/6569/onnx/model.onnx';
  expect(isOutdated(lfm)).toBe(true);
  for (const m of Object.values(CAPTION_MODELS)) {
    expect([m.encoderUrl, m.decoderUrl, m.encoderData?.url ?? m.decoderUrl].some(isOutdated)).toBe(
      false,
    );
  }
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
