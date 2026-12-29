import { useCallback, useEffect, useRef, useState } from 'react';
import { getEngine } from '@/lib/engines/registry';
import { EngineError } from '@/lib/errors';
import type { Lang } from '@/lib/languages';
import { sessionStore } from '@/lib/session/store';
import { loadLastSummaryOptions } from '@/lib/summary-options';
import type { Utterance } from '@/lib/types';

/** Whether a line goes into the summary. */
export const hasText = (u: Utterance) => u.status !== 'skipped' && Boolean(u.sourceText);

/**
 * Lines in speech order, as summary engines expect them. A line without a finished translation
 * goes in with its original alone, so one that was just corrected isn't left out.
 */
function transcriptLines() {
  const { ids, byId } = sessionStore.getState();
  return ids
    .map((id) => byId[id])
    .filter(hasText)
    .map((u) => ({
      seq: u.seq,
      sourceText: u.sourceText!,
      translation: u.status === 'done' ? u.translation : undefined,
    }));
}

/** Whether a line's original has changed since `lines` were taken. */
function changedSince(lines: ReturnType<typeof transcriptLines>): boolean {
  const now = new Map(transcriptLines().map((l) => [l.seq, l.sourceText]));
  return lines.some((l) => now.get(l.seq) !== l.sourceText);
}

export type SummaryPhase = 'idle' | 'working' | 'error';

/**
 * Generates the session summary in `lang` with the chosen engine and saves it to the session,
 * calling `onText` with the text so far while it streams. Once `signal` aborts (a newer
 * request, or leaving), nothing more is reported or saved, even from an engine that keeps
 * going. Resolves true when saved, false when aborted; throws an `EngineError` on failure.
 */
export async function generateSummary(
  lang: Lang,
  signal: AbortSignal,
  onText: (text: string) => void,
): Promise<boolean> {
  const session = sessionStore.getState().session;
  if (!session) return false;
  const engine = getEngine('summary');
  if (engine.id === 'device' && sessionStore.getState().recorder === 'listening') {
    // One GPU: the lines being spoken would have to wait for the summary.
    throw new EngineError('unavailable', 'Pause listening first, then summarize.', {
      engine: 'device',
    });
  }
  const options = session.summaryOptions ?? loadLastSummaryOptions();
  // Custom servers switch thinking on in different ways, and the on-device model can't.
  const thinking = options.thinking && engine.id === 'server';
  const utterances = transcriptLines();
  let text = '';
  try {
    text = await engine.summarize(
      {
        utterances,
        glossary: session.glossary,
        meetingContext: session.meetingContext,
        outputLang: lang,
        style: options.style,
        instructions: options.instructions,
        ...(thinking && { thinking }),
      },
      (delta) => {
        if (signal.aborted) return;
        text += delta;
        onText(text);
      },
      signal,
    );
  } catch (err) {
    if (signal.aborted || (err as Error)?.name === 'AbortError') return false;
    if (err instanceof EngineError && err.needsPasscode) {
      sessionStore.getState().setNeedsAccessToken(true);
    }
    throw err;
  }
  if (signal.aborted) return false;
  if (!text.trim()) {
    throw new EngineError(
      'upstream',
      thinking
        ? 'The summary came back empty. Try again, or turn off Higher quality.'
        : 'The summary came back empty.',
      { engine: engine.id },
    );
  }
  sessionStore.getState().setSummary(text.trim(), lang, changedSince(utterances));
  // Keep what was used with the session, so it doesn't follow later choices made elsewhere.
  if (!sessionStore.getState().session?.summaryOptions)
    sessionStore.getState().setSummaryOptions(options);
  return true;
}

/**
 * The summary panel's state: streams the summary into `streamed`, then saves it to the
 * session. A new request (or unmounting) aborts the one in flight.
 */
export function useSummary() {
  const [phase, setPhase] = useState<SummaryPhase>('idle');
  const [streamed, setStreamed] = useState('');
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const generate = useCallback(async (lang: Lang) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    if (!sessionStore.getState().session) return;
    setPhase('working');
    setStreamed('');
    setError('');
    try {
      if (await generateSummary(lang, controller.signal, setStreamed)) setPhase('idle');
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof EngineError ? err.message : 'Could not summarize.');
      setPhase('error');
    }
  }, []);

  return { phase, streamed, error, generate };
}
