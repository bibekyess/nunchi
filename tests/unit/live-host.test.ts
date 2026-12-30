import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { saveSession } from '@/lib/db/dexie';
import { mergeSaved } from '@/lib/live/host';
import { sessionStore } from '@/lib/session/store';
import type { Utterance } from '@/lib/types';

const state = () => sessionStore.getState();
let sessionId = '';

const line = (over: Partial<Utterance> = {}): Utterance => ({
  id: `${sessionId}-a`,
  sessionId,
  seq: 0,
  startedAt: 0,
  durationMs: 1000,
  status: 'done',
  sourceLang: 'ko',
  targetLang: 'en',
  sourceText: '안녕하세요.',
  translation: 'Hello.',
  ...over,
});

/** What this tab has, and what another tab saved, once this one has caught up. */
async function merged(mine: Partial<Utterance>, saved: Partial<Utterance>) {
  state().addUtterance(line(mine));
  await saveSession(state().session!, [line(saved)]);
  await mergeSaved(sessionId);
  return state().byId[`${sessionId}-a`];
}

beforeEach(() => {
  sessionId = `s${Math.random()}`;
  sessionStore.setState({ session: null });
  state().startSession(sessionId);
});

describe('mergeSaved', () => {
  it('takes over a correction made in the other tab', async () => {
    const saved = { sourceText: '지민 님, 안녕하세요.', translation: 'Hello, Jimin.', editedAt: 5 };
    expect(await merged({}, saved)).toMatchObject(saved);
  });

  it('keeps the newer of two corrections', async () => {
    const mine = { sourceText: '새 문장.', editedAt: 9 };
    expect(await merged(mine, { sourceText: '옛 문장.', editedAt: 5 })).toMatchObject(mine);
  });

  it('never puts old text back over a correction that failed to translate', async () => {
    const mine = { sourceText: '새 문장.', status: 'error' as const, editedAt: 9 };
    expect(await merged(mine, {})).toMatchObject(mine);
  });

  it('fills in a line that failed here, and leaves a finished one alone', async () => {
    expect(await merged({ status: 'error', translation: '' }, {})).toMatchObject({
      status: 'done',
      translation: 'Hello.',
    });
    await saveSession(state().session!, [line({ translation: 'Hi.' })]);
    await mergeSaved(sessionId);
    expect(state().byId[`${sessionId}-a`].translation).toBe('Hello.');
  });
});
