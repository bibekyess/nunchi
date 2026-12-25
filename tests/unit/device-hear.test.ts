import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpokenLang, Transcript } from '@/lib/device/protocol';

const mocks = vi.hoisted(() => ({ transcribe: vi.fn() }));
vi.mock('@/lib/device/runtime', () => mocks);
const { hearClip, pickTranscript } = await import('@/lib/device/hear');

const t = (lang: SpokenLang, text: string, confidence: number): Transcript => ({
  lang,
  text,
  confidence,
});
const clip = (seconds: number) => new Float32Array(16_000 * seconds);
const langsAsked = () => mocks.transcribe.mock.calls.map(([job]) => job.langs);

beforeEach(() => mocks.transcribe.mockReset());

// Real output for one-second clips from the comparison in DECISIONS.md.
describe('picking between Korean and English', () => {
  const korean = [
    t('ko', '이제 과학적 대립.', -0.333),
    t('en', 'Is there quarks of data?', -0.213),
  ];

  it('leans toward the language of the line before', () => {
    expect(pickTranscript(korean, 'ko')).toEqual({ text: '이제 과학적 대립.', language: 'ko' });
    expect(pickTranscript(korean)).toMatchObject({ language: 'en' });
  });

  it('lets a clearly surer transcript win over the line before', () => {
    const english = [t('ko', '아, 아, 아.', -1.044), t('en', 'the East African', -0.126)];
    expect(pickTranscript(english, 'ko')).toMatchObject({ language: 'en' });
  });

  it('goes by the text, not by the language asked for', () => {
    expect(pickTranscript([t('ko', 'The East African.', -0.113)])).toMatchObject({
      language: 'en',
    });
    expect(pickTranscript([t('ko', '残り1万。', -0.1), t('en', '', 0)])).toBeNull();
  });
});

describe('hearing a clip', () => {
  it('tries both languages under 4 seconds, and detects from there on', async () => {
    mocks.transcribe.mockResolvedValue([t('ko', '네.', -0.1), t('en', 'Yeah.', -0.5)]);
    expect(await hearClip(clip(3), 'auto', 'ko')).toEqual({ text: '네.', language: 'ko' });
    mocks.transcribe.mockResolvedValue([t('auto', 'See you on Friday.', -0.1)]);
    expect(await hearClip(clip(4), 'auto', 'ko')).toMatchObject({ language: 'en' });
    expect(langsAsked()).toEqual([['ko', 'en'], ['auto']]);
  });

  it('hears a long clip again when a third language came back', async () => {
    mocks.transcribe
      .mockResolvedValueOnce([t('auto', '目見えますね。', -0.3)])
      .mockResolvedValueOnce([t('ko', '눈에 보이네요.', -0.4), t('en', 'No money.', -0.9)]);
    expect(await hearClip(clip(5), 'auto')).toEqual({ text: '눈에 보이네요.', language: 'ko' });
  });

  it('keeps a fixed language, and gives text without letters the language before', async () => {
    mocks.transcribe.mockResolvedValue([t('ko', '2026', -0.1)]);
    expect(await hearClip(clip(1), 'ko')).toEqual({ text: '2026', language: 'ko' });
    expect(await hearClip(clip(1), 'auto', 'en')).toEqual({ text: '2026', language: 'en' });
    expect(langsAsked()).toEqual([['ko'], ['ko', 'en']]);
  });
});
