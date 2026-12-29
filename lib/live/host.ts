// Connects the live publisher to the browser and to React.
import { create } from 'zustand';
import { subscribeAccessToken } from '@/lib/engines/server';
import { loadSession } from '@/lib/db/dexie';
import { recoverUtterance } from '@/lib/db/persist';
import { sessionStore } from '@/lib/session/store';
import { useOnDevice } from '@/lib/settings/on-device';
import { hostApi } from './host-client';
import { LIVE_OFF, LivePublisher, type LiveView, type LockRequest } from './publisher';
import { liveRecords, recordedSessions } from './record';

interface LiveState extends LiveView {
  /** Null while no session is open. */
  publisher: LivePublisher | null;
}

export const useLiveStore = create<LiveState>()(() => ({ ...LIVE_OFF, publisher: null }));

/** The session is being shared, even if the server can't be reached at the moment. */
export const selectIsLive = (s: LiveView) => s.code !== null && s.phase !== 'stopping';

/**
 * Whether going live would send text the host wanted kept on the device: the On-device switch is
 * on, or some of this session was made with it, even if it is off by now.
 */
export function needsDeviceConsent(): boolean {
  const session = sessionStore.getState().session;
  return (
    useOnDevice.getState().on ||
    session?.usedDevice === true ||
    Object.values(session?.engines ?? {}).includes('device')
  );
}

/** Held by the tab that publishes a session. Without Web Locks (plain HTTP) every tab may. */
async function publisherLock(
  sessionId: string,
  { signal, steal, onLost }: LockRequest,
): Promise<() => void> {
  if (!navigator.locks) return () => {};
  return new Promise((resolve, reject) => {
    let held = false;
    navigator.locks
      .request(
        `nunchi.live.${sessionId}`,
        steal ? { steal } : { signal }, // the two can't be combined
        () =>
          new Promise<void>((release) => {
            held = true;
            resolve(release);
          }),
      )
      .catch((err) => (held ? onLost() : reject(err)));
  });
}

/**
 * Adds lines another tab saved, and corrections made there. Never removes a line, nor replaces a
 * finished one otherwise.
 */
export async function mergeSaved(sessionId: string): Promise<void> {
  const saved = await loadSession(sessionId);
  const state = sessionStore.getState();
  if (!saved || state.session?.id !== sessionId) return;
  for (const line of saved.utterances.map(recoverUtterance)) {
    const mine = state.byId[line.id];
    if (!mine) {
      state.addUtterance(line);
      continue;
    }
    const corrected = (line.editedAt ?? 0) > (mine.editedAt ?? 0);
    const recovered =
      line.status === 'done' && mine.status === 'error' && line.editedAt === mine.editedAt;
    if (corrected || recovered) state.patchUtterance(line.id, line);
  }
}

/** Runs the publisher for the open session. Returns its cleanup. */
export function attachLive(sessionId: string): () => void {
  const publisher = new LivePublisher({
    sessionId,
    store: sessionStore,
    api: hostApi,
    records: liveRecords,
    needsConsent: needsDeviceConsent,
    lock: (request) => publisherLock(sessionId, request),
    refresh: () => mergeSaved(sessionId),
    onChange: (view) => useLiveStore.setState(view),
  });
  useLiveStore.setState({ publisher });

  const wake = () => publisher.wake();
  const leave = () => publisher.leave();
  const onVisible = () => document.visibilityState === 'visible' && wake();
  const stopWatching = [subscribeAccessToken(wake), useOnDevice.subscribe(wake)];
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('online', wake);
    window.removeEventListener('pageshow', wake);
    window.removeEventListener('pagehide', leave);
    document.removeEventListener('visibilitychange', onVisible);
    stopWatching.forEach((stop) => stop());
    publisher.dispose();
    useLiveStore.setState({ publisher: null });
  };
}

/** Stops sharing a session that isn't open (it is being deleted). */
export async function stopSharing(sessionId: string): Promise<void> {
  const record = liveRecords.load(sessionId);
  if (!record) return;
  liveRecords.save(sessionId, { ...record, stopping: true });
  await hostApi.stop(record.hostKey);
  liveRecords.save(sessionId, null);
}

/** Retries stops the server never confirmed, for sessions that may never be opened again. */
export function finishPendingStops(): void {
  for (const id of recordedSessions()) {
    if (liveRecords.load(id)?.stopping) stopSharing(id).catch(() => {}); // next visit
  }
}
