import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildEngines, getEngines, needsNetwork } from '@/lib/engines/registry';
import { sanitizeOnDevice, saveOnDevice } from '@/lib/settings/on-device';
import { getEngineChoice, useEngineSettings } from '@/lib/settings/use-engine-settings';

vi.mock('@/lib/device/runtime', async (original) => ({
  ...(await original<typeof import('@/lib/device/runtime')>()),
  transcribe: vi.fn(async () => [{ lang: 'auto', text: '안녕하세요.', confidence: -0.1 }]),
  generate: vi.fn(async (_job, _priority, onDelta: (d: string) => void) => {
    onDelta('Hello.');
    return 'Hello.';
  }),
}));

const mixed = { speech: 'endpoint', translate: 'server', summary: 'endpoint' } as const;
const request = { context: [], glossary: [], text: '안녕하세요.' };

afterEach(() => {
  saveOnDevice({ on: false, captions: 'nano' });
  vi.unstubAllGlobals();
});

describe('the On-device switch', () => {
  it('follows another tab switching it on, but only after this tab stops recording', async () => {
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null });
    vi.stubGlobal('window', new EventTarget());
    vi.resetModules();
    const { getOnDevice, ON_DEVICE_KEY } = await import('@/lib/settings/on-device');
    const { sessionStore } = await import('@/lib/session/store');
    const otherTab = (on: boolean) => {
      items.set(ON_DEVICE_KEY, JSON.stringify({ on, captions: 'nano' }));
      window.dispatchEvent(Object.assign(new Event('storage'), { key: ON_DEVICE_KEY }));
    };
    sessionStore.getState().setRecorder('listening');
    otherTab(true);
    expect(getOnDevice().on).toBe(false);
    sessionStore.getState().setRecorder('idle');
    expect(getOnDevice().on).toBe(true);
    otherTab(false);
    expect(getOnDevice().on).toBe(true);
  });

  it('takes every task, and gives back the earlier setup when it goes off', () => {
    useEngineSettings.getState().setChoice(mixed);
    saveOnDevice({ on: true, captions: 'nano' });
    expect(getEngineChoice()).toEqual({ speech: 'device', translate: 'device', summary: 'device' });
    expect(needsNetwork(getEngineChoice())).toBe(false);
    saveOnDevice({ on: false, captions: 'nano' });
    expect(getEngineChoice()).toEqual(mixed);
  });

  it('sends nothing anywhere while it is on', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    useEngineSettings.getState().setChoice(mixed);
    saveOnDevice({ on: true, captions: 'nano' });
    const { speech, translate, summary } = getEngines();
    await Promise.all([speech.status(), translate.status(), summary.status()]);
    const heard = await speech.transcribe(new Float32Array(16_000 * 5), { language: 'auto' });
    expect(heard).toMatchObject({ text: '안녕하세요.', language: 'ko', durationMs: 5000 });
    const text = await translate.translate(
      { ...request, sourceLang: 'ko', targetLang: 'en' },
      () => {},
    );
    expect(text).toBe('Hello.');
    const parts: string[] = [];
    await summary.summarize(
      { utterances: [{ seq: 0, sourceText: '안녕하세요.' }], glossary: [], outputLang: 'en' },
      (d) => parts.push(d),
    );
    expect(parts.join('')).toBe('Hello.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses languages other than Korean and English', async () => {
    const { translate } = buildEngines({ ...mixed, translate: 'device' });
    await expect(
      translate.translate({ ...request, sourceLang: 'en', targetLang: 'ne' }, () => {}),
    ).rejects.toThrow(/doesn't support Nepali/);
  });

  it('reads any stored value as valid settings', () => {
    expect(sanitizeOnDevice(null)).toEqual({ on: false, captions: 'nano' });
    expect(sanitizeOnDevice({ on: 'yes', captions: 'huge' })).toEqual({
      on: false,
      captions: 'nano',
    });
    expect(sanitizeOnDevice({ on: true, captions: 'full' })).toEqual({
      on: true,
      captions: 'full',
    });
  });
});
