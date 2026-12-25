import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { ScreenWakeLock } from '@/lib/browser/wake-lock';
import { sessionStore } from '@/lib/session/store';
import type { Session, Utterance } from '@/lib/types';
import type { LiveEvent, LiveMeta } from './contract';
import { toUtterance } from './public-line';
import { LiveViewer, type ViewerPhase } from './viewer';

interface ViewerState {
  phase: ViewerPhase;
  /** Null until the first connection. */
  meta: LiveMeta | null;
  /** When the transcript stops being readable, by this device's clock. */
  readableUntil: number | null;
  summary: string | null;
}

const START: ViewerState = { phase: 'connecting', meta: null, readableUntil: null, summary: null };

export const useViewerStore = create<ViewerState>()(() => START);

const viewedId = (code: string) => `live:${code}`;

/**
 * Puts what arrives into the session store of this tab, which the transcript components read.
 * Nothing saves it: persistence only runs on the host's session page.
 */
function apply(code: string, event: Extract<LiveEvent, { type: 'snapshot' | 'update' }>) {
  const sessionId = viewedId(code);
  const { session: current, ids, byId } = sessionStore.getState();
  const { meta } = event;
  let session = current;
  if (meta) {
    session = {
      id: sessionId,
      title: meta.title,
      createdAt: current?.id === sessionId ? current.createdAt : Date.now(),
      mode: meta.mode,
      glossary: [],
    } satisfies Session;
    useViewerStore.setState({
      meta,
      readableUntil: meta.readableMs === undefined ? null : Date.now() + meta.readableMs,
    });
  }
  const lines: Record<string, Utterance> = event.type === 'snapshot' ? {} : { ...byId };
  if (event.type === 'update') for (const id of event.removed ?? []) delete lines[id];
  for (const line of event.lines ?? []) lines[line.id] = toUtterance(line, sessionId);
  const linesChanged =
    event.type === 'snapshot' || Boolean(event.lines?.length || event.removed?.length);
  sessionStore.setState({
    session,
    ...(linesChanged && {
      byId: lines,
      ids:
        event.lines?.every((l) => ids.includes(l.id)) && event.type === 'update' && !event.removed
          ? ids
          : Object.values(lines)
              .sort((a, b) => a.seq - b.seq)
              .map((u) => u.id),
    }),
    ...(event.liveDraft !== undefined && {
      liveDraft: event.liveDraft,
      speaking: event.liveDraft !== '',
    }),
  });
  if (event.type === 'snapshot') useViewerStore.setState({ summary: event.summary ?? null });
  else if (event.summary !== undefined) useViewerStore.setState({ summary: event.summary });
}

function clearTranscript(code: string) {
  if (sessionStore.getState().session?.id !== viewedId(code)) return;
  sessionStore.setState({ session: null, ids: [], byId: {}, liveDraft: '', speaking: false });
}

/** Watches the live session `code` while mounted. Returns a function that starts over. */
export function useLiveViewer(code: string): () => void {
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    useViewerStore.setState(START);
    const viewer = new LiveViewer({
      code,
      onEvent: (event) => apply(code, event),
      onPhase: (phase) => {
        useViewerStore.setState({ phase });
        if (phase === 'reconnecting') sessionStore.setState({ liveDraft: '', speaking: false });
        // The host took it back, or its hour is over: don't keep a copy on screen.
        if (phase === 'stopped' || phase === 'expired' || phase === 'missing') {
          clearTranscript(code);
          useViewerStore.setState({ meta: null, summary: null });
        }
      },
    });
    const wake = () => viewer.wake();
    const onVisible = () => document.visibilityState === 'visible' && wake();
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', onVisible);
      viewer.dispose();
      clearTranscript(code);
    };
  }, [code, attempt]);

  // Reading along, nobody touches the screen: keep it on while there is something to follow.
  const following = useViewerStore((s) => s.phase === 'open' && s.meta?.status === 'listening');
  useEffect(() => {
    if (!following) return;
    const lock = new ScreenWakeLock();
    void lock.acquire();
    return () => lock.dispose();
  }, [following]);

  return () => setAttempt((n) => n + 1);
}
