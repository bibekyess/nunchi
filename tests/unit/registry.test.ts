import { afterEach, describe, expect, it } from 'vitest';
import { serverSpeech, serverSummary, serverTranslate } from '@/lib/engines/server';
import { buildEngines, ENGINE_LABELS, needsNetwork } from '@/lib/engines/registry';
import { ENGINE_IDS } from '@/lib/engines/types';
import { EngineError } from '@/lib/errors';
import { DEFAULT_ENDPOINTS, DEFAULT_ENGINE_CHOICE } from '@/lib/settings/engine-settings';
import { DEFAULT_ON_DEVICE, saveOnDevice } from '@/lib/settings/on-device';

afterEach(() => saveOnDevice(DEFAULT_ON_DEVICE));

describe('engine registry', () => {
  it('uses the server engines by default', () => {
    expect(buildEngines(DEFAULT_ENGINE_CHOICE)).toEqual({
      speech: serverSpeech,
      translate: serverTranslate,
      summary: serverSummary,
    });
  });

  it('has an engine for every id, tagged with that id', () => {
    for (const id of ENGINE_IDS) {
      const engines = buildEngines({ speech: id, translate: id, summary: id }, DEFAULT_ENDPOINTS);
      expect([engines.speech.id, engines.translate.id, engines.summary.id]).toEqual([id, id, id]);
      expect(ENGINE_LABELS[id]).toBeTruthy();
    }
  });

  it('never falls back to the server when the on-device models are missing', async () => {
    saveOnDevice({ on: true, captions: 'nano' });
    const engines = buildEngines(
      { speech: 'device', translate: 'device', summary: 'server' },
      DEFAULT_ENDPOINTS,
    );
    expect(engines.speech.id).toBe('device');
    expect(engines.translate.id).toBe('device');
    expect(engines.summary).toBe(serverSummary);
    expect(await engines.speech.status()).toEqual({
      state: 'unavailable',
      reason: 'Models not downloaded',
    });

    const err = await engines.speech
      .transcribe(new Float32Array(16), { language: 'auto' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect(err).toMatchObject({ kind: 'unavailable', retryable: false });
    await expect(
      engines.translate.translate(
        { text: 'x', sourceLang: 'ko', targetLang: 'en', context: [], glossary: [] },
        () => {},
      ),
    ).rejects.toThrow(/models aren't downloaded/);
  });

  it('needs the network while any task uses the server', () => {
    expect(needsNetwork(DEFAULT_ENGINE_CHOICE, DEFAULT_ENDPOINTS)).toBe(true);
    expect(
      needsNetwork({ speech: 'device', translate: 'device', summary: 'server' }, DEFAULT_ENDPOINTS),
    ).toBe(true);
    expect(
      needsNetwork({ speech: 'device', translate: 'device', summary: 'device' }, DEFAULT_ENDPOINTS),
    ).toBe(false);
  });

  it('builds custom endpoint engines; only remote endpoints need the network', () => {
    const local = {
      ...DEFAULT_ENDPOINTS.translate,
      baseUrl: 'http://localhost:11434/v1',
      model: 'm',
    };
    const remote = { ...local, baseUrl: 'https://gpu.example.com/v1' };
    const all = { speech: 'endpoint', translate: 'endpoint', summary: 'endpoint' } as const;
    const engines = buildEngines(all, {
      speech: local,
      translate: local,
      summary: { ...local, sameAsTranslate: true },
    });
    expect([engines.speech.id, engines.translate.id, engines.summary.id]).toEqual([
      'endpoint',
      'endpoint',
      'endpoint',
    ]);
    expect(
      needsNetwork(all, {
        speech: local,
        translate: local,
        summary: { ...remote, sameAsTranslate: true },
      }),
    ).toBe(false); // the summary borrows the (local) translation endpoint
    expect(
      needsNetwork(all, {
        speech: local,
        translate: local,
        summary: { ...remote, sameAsTranslate: false },
      }),
    ).toBe(true);
  });
});
