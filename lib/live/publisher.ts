import type { StoreApi } from 'zustand';
import type { SessionState } from '@/lib/session/store';
import {
  MAX_BATCH_LINES,
  MAX_LIVE_MS,
  MAX_SOURCE_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  READABLE_MS,
  type LiveLine,
  type LiveStatus,
  type PublishBody,
} from './contract';
import { LiveApiError, type HostApi } from './host-client';
import { toLiveLine } from './public-line';
import type { LiveRecord, RecordStore } from './record';

/** Changes are collected this long, so a streaming translation is a few requests a second. */
export const FLUSH_MS = 400;
/** With nothing to say, the host still reports this often (and learns the viewer count). */
export const HEARTBEAT_MS = 10_000;
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** Text in one update; the server takes 512 KB. */
const BATCH_CHARS = 60_000;
/** Browsers allow 64 KB for requests that outlive the page. */
const LEAVE_CHARS = 6_000;
const LEAVE_LINES = 50;
/** Not recording for this long, with a transcript to read, counts as the end. */
export const IDLE_END_MS = 60_000;
/** A tab that waited longer than this for its turn may have missed lines from the other one. */
const BEHIND_MS = 100;

export type LivePhase =
  | 'off'
  | 'starting'
  | 'live'
  | 'reconnecting' // the server can't be reached; recording goes on
  | 'passcode' // reopening after a restart needs the passcode again
  | 'confirm' // the on-device switch is on and the host hasn't agreed to send text
  | 'elsewhere' // another tab with this session is publishing
  | 'stopping'; // stop was asked for, the server hasn't confirmed

export interface LiveView {
  phase: LivePhase;
  /** For the viewers' link. */
  code: string | null;
  viewers: number;
  endedAt?: number;
  /** The summary the host chose to share. */
  summary?: string;
  /** The summary the server has confirmed, so viewers can see it. */
  sentSummary?: string;
  /** Why the last attempt to go live failed, or why the session is over. */
  notice: 'passcode' | 'over' | { error: string } | null;
}

export const LIVE_OFF: LiveView = { phase: 'off', code: null, viewers: 0, notice: null };

export interface LockRequest {
  signal: AbortSignal;
  /** Take over from the tab that has it instead of waiting. */
  steal: boolean;
  /** Another tab took over. */
  onLost: () => void;
}

export interface PublisherDeps {
  sessionId: string;
  store: StoreApi<SessionState>;
  api: HostApi;
  records: RecordStore;
  /** Whether text would be sent although the host chose on-device processing. */
  needsConsent: () => boolean;
  /** Resolves with a release function once this is the only tab publishing the session. */
  lock: (request: LockRequest) => Promise<() => void>;
  /** Adds what another tab saved to this session since it was opened here. */
  refresh: () => Promise<void>;
  onChange: (view: LiveView) => void;
  now?: () => number;
}

/**
 * Mirrors the open session to the relay. It only watches the session store: whatever goes wrong
 * here is shown as a phase and retried, and never reaches the recorder or the job queue.
 */
export class LivePublisher {
  private view: LiveView = LIVE_OFF;
  private record: LiveRecord | null = null;
  private release: (() => void) | null = null;
  private locking: AbortController | null = null;
  private disposed = false;
  private readonly now: () => number;
  private readonly unsubscribe: () => void;

  private dirty = new Set<string>();
  private changed = false;
  /** Where a full sync stands: not begun, or some of it sent. Null when up to date. */
  private sync: 'begin' | 'rest' | null = null;
  private summaryDirty = false;
  private sentSummary: string | undefined;
  /** What the update under way carries, until the server has confirmed it. */
  private inFlight: { ids: string[]; summary: boolean } | null = null;
  /** When recording was first seen to be off without the host having stopped it. */
  private idleSince: number | null = null;
  private n = 0;
  private sending = false;
  /** Something urgent came up during a request: follow it with another at once. */
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dueAt = Infinity;
  private retryMs = RETRY_MS;

  constructor(private readonly deps: PublisherDeps) {
    this.now = deps.now ?? Date.now;
    this.unsubscribe = deps.store.subscribe((state, prev) => {
      try {
        this.onStore(state, prev);
      } catch (err) {
        // Thrown here it would land in whoever changed the store: the recorder or the queue.
        console.error('[live] update failed', err);
      }
    });
    this.record = deps.records.load(deps.sessionId);
    if (this.record) this.begin();
  }

  /** Starts sharing. `deviceOk`: the host agreed to send text made on the device. */
  async goLive({ deviceOk = false } = {}): Promise<void> {
    if (this.disposed || this.record || this.view.phase === 'starting') return;
    if (this.deps.needsConsent() && !deviceOk) return;
    this.show({ ...LIVE_OFF, phase: 'starting' });
    try {
      const { hostKey, code } = await this.deps.api.start();
      const record: LiveRecord = { hostKey, code, startedAt: this.now(), deviceOk };
      if (this.disposed) {
        // Left meanwhile: nobody has the link yet, so don't leave it open.
        this.deps.api.stop(hostKey).catch(() => {});
        return;
      }
      this.setRecord(record);
      this.begin();
    } catch (err) {
      const e = err instanceof LiveApiError ? err : null;
      this.show({
        ...LIVE_OFF,
        notice: e?.status === 401 ? 'passcode' : { error: e?.message ?? 'Could not go live.' },
      });
    }
  }

  /** The host agreed that text made on the device goes through the server. */
  confirmDevice(): void {
    if (!this.record) return;
    this.setRecord({ ...this.record, deviceOk: true });
    this.schedule(0);
  }

  /** Shows viewers `summary`, as it is now. Later changes need sharing again. */
  shareSummary(summary: string): void {
    // The tab that publishes wouldn't hear of it.
    if (!this.record || this.record.stopping || !this.release) return;
    this.setRecord({ ...this.record, summary: summary.slice(0, MAX_SUMMARY_CHARS) });
    this.summaryDirty = true;
    this.schedule(0);
  }

  /** Stop sharing: viewers lose access at once. Retried, also after a reload, until it worked. */
  stop(): void {
    if (!this.record) return;
    this.setRecord({ ...this.record, stopping: true });
    this.show({ ...this.view, phase: 'stopping' });
    this.retryMs = RETRY_MS;
    this.schedule(0);
  }

  /** The host has read why sharing is over. */
  dismissNotice(): void {
    if (!this.record && this.view.phase === 'off') this.show(LIVE_OFF);
  }

  /** Something outside changed (network back, passcode entered, on-device switched). */
  wake(): void {
    if (!this.record) return;
    this.retryMs = RETRY_MS;
    this.schedule(0);
  }

  /** The page is closing or hidden for good: tell viewers now rather than after a silence. */
  leave(): void {
    if (!this.canSend()) return;
    // This update outranks the one under way, which is ignored if it arrives later.
    for (const id of this.inFlight?.ids ?? []) this.dirty.add(id);
    this.summaryDirty ||= this.inFlight?.summary ?? false;
    const { body } = this.takeBatch(LEAVE_CHARS, LEAVE_LINES);
    // Too big a request would not be sent at all.
    if ((body.summary?.length ?? 0) > LEAVE_CHARS) body.summary = undefined;
    // Not the end of a full sync, even if it looks like one: an update still under way may be
    // cut off, and its lines would be removed.
    this.deps.api.leave(this.record!.hostKey, {
      ...body,
      syncBegin: undefined,
      syncEnd: undefined,
      away: true,
    });
    // Whatever this request carried may be lost, so if the page comes back, start over.
    this.beginSync();
  }

  dispose(): void {
    if (this.disposed) return;
    this.leave();
    this.disposed = true;
    this.unsubscribe();
    if (this.timer) clearTimeout(this.timer);
    this.locking?.abort();
    this.release?.();
    this.deps.onChange(LIVE_OFF);
  }

  private canSend() {
    return Boolean(
      !this.disposed &&
      this.release &&
      this.deps.store.getState().session?.id === this.deps.sessionId &&
      this.record &&
      !this.record.stopping &&
      !(this.deps.needsConsent() && !this.record.deviceOk),
    );
  }

  /** Shows a new view. The parts kept in the record always come from it. */
  private show(view: LiveView) {
    if (this.disposed) return;
    this.view = {
      ...view,
      code: this.record?.code ?? null,
      endedAt: this.record?.endedAt,
      summary: this.record?.summary,
      sentSummary: this.record ? this.sentSummary : undefined,
    };
    this.deps.onChange(this.view);
  }

  private setRecord(record: LiveRecord | null) {
    this.record = record;
    this.deps.records.save(this.deps.sessionId, record);
    if (record) this.show(this.view);
  }

  private begin() {
    this.beginSync();
    if (this.record?.stopping) {
      this.show({ ...LIVE_OFF, phase: 'stopping' });
      this.schedule(0);
      return;
    }
    this.show({ ...LIVE_OFF, phase: 'starting' });
    this.acquire(false);
  }

  /** Waits for its turn to publish, or takes it (`steal`). */
  private acquire(steal: boolean) {
    this.locking?.abort();
    const locking = new AbortController();
    this.locking = locking;
    const current = () => this.locking === locking && !this.disposed && this.record !== null;
    const askedAt = this.now();
    // Only another tab makes this wait; it is brief after a reload.
    const waiting = setTimeout(() => {
      if (current() && !this.release && !this.record!.stopping) {
        this.show({ ...this.view, phase: 'elsewhere' });
      }
    }, 500);
    const onLost = () => {
      if (!current()) return;
      this.release = null;
      if (!this.record!.stopping) this.show({ ...this.view, phase: 'elsewhere', viewers: 0 });
      this.acquire(false);
    };
    const start = async (release: () => void) => {
      const behind = steal || this.view.phase === 'elsewhere' || this.now() - askedAt > BEHIND_MS;
      if (current() && behind) {
        await this.deps.refresh().catch((err) => console.error('[live] refresh failed', err));
      }
      if (!current()) return release();
      this.release = release;
      // The other tab may have stopped or changed it while we waited.
      const saved = this.deps.records.load(this.deps.sessionId);
      if (saved) this.record = saved;
      else if (this.view.phase === 'elsewhere') return this.over(null);
      const { recorder } = this.deps.store.getState();
      if (this.record!.endedAt !== undefined && recorder === 'listening') {
        this.setRecord({ ...this.record!, endedAt: undefined });
      }
      if (behind) {
        this.beginSync();
        // Send everything, but remove nothing: the other tab may have had lines we don't.
        this.sync = null;
      }
      this.schedule(0);
    };
    this.deps
      .lock({ signal: locking.signal, steal, onLost })
      .then(start, () => {}) // rejected: disposed or replaced while waiting
      .finally(() => clearTimeout(waiting));
  }

  private beginSync() {
    this.dirty = new Set(this.deps.store.getState().ids);
    this.sync = 'begin';
    this.summaryDirty = this.record?.summary !== undefined;
  }

  /** Not live any more; forgets the link. */
  private over(notice: LiveView['notice']) {
    this.sentSummary = undefined;
    this.idleSince = null;
    this.setRecord(null);
    this.release?.();
    this.release = null;
    this.locking?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dueAt = Infinity;
    this.show({ ...LIVE_OFF, notice });
  }

  private onStore(state: SessionState, prev: SessionState) {
    if (!this.record || state.session?.id !== this.deps.sessionId) return;
    if (state.byId !== prev.byId) {
      for (const id of state.ids) if (state.byId[id] !== prev.byId[id]) this.dirty.add(id);
    }
    if (state.recorder !== prev.recorder) {
      const wasRecording = prev.recorder === 'listening' || prev.recorder === 'paused';
      if (!this.release) {
        // Another tab publishes. Recording happens here now, so publishing must too.
        if (state.recorder === 'listening' && this.view.phase === 'elsewhere') this.acquire(true);
      } else if (state.recorder === 'listening' && this.record.endedAt !== undefined) {
        this.setRecord({ ...this.record, endedAt: undefined });
      } else if (state.recorder === 'idle' && wasRecording) {
        this.setRecord({ ...this.record, endedAt: this.now() });
      }
    }
    if (
      this.dirty.size > 0 ||
      state.recorder !== prev.recorder ||
      state.liveDraft !== prev.liveDraft ||
      state.speaking !== prev.speaking ||
      state.session?.title !== prev.session?.title ||
      state.session?.mode !== prev.session?.mode
    ) {
      this.changed = true;
      // While the server can't be reached, wait for the retry instead.
      if (this.view.phase === 'live' || this.view.phase === 'starting') this.schedule(FLUSH_MS);
    }
  }

  private status(): LiveStatus {
    if (this.record?.endedAt !== undefined) return 'ended';
    const { recorder } = this.deps.store.getState();
    if (recorder === 'listening') return 'listening';
    return recorder === 'idle' || recorder === 'error' ? 'waiting' : 'paused';
  }

  /**
   * Recording also ends without a Stop here: after a reload or a mic error, or before going live.
   * The hour until the text is deleted must start then too.
   */
  private noticeIdle() {
    const { recorder, ids } = this.deps.store.getState();
    const idle = (recorder === 'idle' || recorder === 'error') && ids.length > 0;
    if (!idle || this.record!.endedAt !== undefined) {
      this.idleSince = null;
      return;
    }
    this.idleSince ??= this.now();
    if (this.now() - this.idleSince >= IDLE_END_MS) {
      this.setRecord({ ...this.record!, endedAt: this.now() });
    }
  }

  /** The next update: as many changed lines as fit, oldest first. */
  private takeBatch(
    maxChars: number,
    maxLines = MAX_BATCH_LINES,
  ): { body: PublishBody; ids: string[] } {
    const { ids, byId, session, speaking, liveDraft } = this.deps.store.getState();
    const lines: LiveLine[] = [];
    let chars = 0;
    for (const id of ids) {
      if (!this.dirty.has(id)) continue;
      const line = toLiveLine(byId[id]);
      const size =
        (line.sourceText?.length ?? 0) +
        (line.translation?.length ?? 0) +
        (line.draft?.length ?? 0);
      if (lines.length >= maxLines || (lines.length > 0 && chars + size > maxChars)) break;
      chars += size;
      lines.push(line);
    }
    for (const line of lines) this.dirty.delete(line.id);
    const status = this.status();
    this.n = Math.max(this.now(), this.n + 1);
    return {
      ids: lines.map((l) => l.id),
      body: {
        n: this.n,
        title: (session?.title ?? '').slice(0, MAX_TITLE_CHARS),
        mode: session!.mode,
        status,
        ...(status === 'ended' && {
          endedMsAgo: Math.max(0, this.now() - this.record!.endedAt!),
        }),
        liveDraft: speaking ? liveDraft.slice(0, MAX_SOURCE_CHARS) : '',
        lines,
        ...(this.summaryDirty && { summary: this.record?.summary }),
        ...(this.sync === 'begin' && { syncBegin: true }),
        ...(this.sync && this.dirty.size === 0 && { syncEnd: true }),
      },
    };
  }

  private schedule(ms: number) {
    if (this.disposed) return;
    if (this.sending && ms === 0) {
      this.again = true;
      return;
    }
    const at = this.now() + ms;
    if (this.timer && this.dueAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.dueAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.dueAt = Infinity;
      void this.flush();
    }, ms);
  }

  private async flush(): Promise<void> {
    // The request under way schedules the next one when it ends.
    if (this.sending || this.disposed || !this.record) return;
    this.sending = true;
    let next: number | null = null;
    try {
      next = await this.step();
    } catch (err) {
      console.error('[live] publishing failed', err);
      next = this.backOff();
    } finally {
      this.sending = false;
    }
    if (this.again) next = 0;
    this.again = false;
    if (next !== null && this.record) this.schedule(next);
  }

  private backOff(): number {
    const wait = this.retryMs;
    this.retryMs = Math.min(wait * 2, RETRY_MAX_MS);
    return wait;
  }

  /** One request. Returns when to make the next one, or null to wait for `wake`. */
  private async step(): Promise<number | null> {
    const record = this.record!;
    if (record.stopping) {
      try {
        await this.deps.api.stop(record.hostKey);
      } catch {
        return this.backOff();
      }
      this.over(null);
      return null;
    }
    const over =
      this.now() >= record.startedAt + MAX_LIVE_MS ||
      (record.endedAt !== undefined && this.now() >= record.endedAt + READABLE_MS);
    if (over) {
      this.over('over');
      return null;
    }
    if (!this.release) return null; // another tab publishes; the lock wakes us
    if (!this.canSend()) {
      this.show({ ...this.view, phase: 'confirm' });
      return null;
    }

    this.noticeIdle();
    const wasBeginning = this.sync === 'begin';
    const hadSummary = this.summaryDirty;
    const { body, ids } = this.takeBatch(BATCH_CHARS);
    this.changed = false;
    if (this.sync) this.sync = body.syncEnd ? null : 'rest';
    this.summaryDirty = false;
    this.inFlight = { ids, summary: hadSummary };
    /** Nothing is lost: it goes out again with the next attempt. */
    const restore = () => {
      for (const id of ids) this.dirty.add(id);
      if (body.syncEnd) this.sync = 'rest';
      if (wasBeginning) this.sync = 'begin';
      this.summaryDirty ||= hadSummary;
    };
    try {
      const { viewers, accepted, n } = await this.deps.api.publish(record.hostKey, body);
      if (!accepted) {
        // A page from before a reload counted further (or the clock went back): count on from there.
        this.n = Math.max(this.n, n);
        restore();
        return 0;
      }
      this.retryMs = RETRY_MS;
      if (body.summary !== undefined) this.sentSummary = body.summary;
      // Taken over by another tab meanwhile: it reports from now on.
      if (!this.release) return null;
      if (this.record && !this.record.stopping) {
        // Not "live" until viewers can read the whole transcript.
        const phase = this.sync && this.view.phase !== 'live' ? 'starting' : 'live';
        this.show({ ...this.view, phase, viewers });
      }
      if (this.sync) return 0;
      return this.dirty.size > 0 || this.changed || this.summaryDirty ? FLUSH_MS : HEARTBEAT_MS;
    } catch (err) {
      restore();
      if (!this.record || this.record.stopping) return 0;
      return this.recover(err, record.hostKey);
    } finally {
      this.inFlight = null;
    }
  }

  private async recover(err: unknown, hostKey: string): Promise<number | null> {
    const status = err instanceof LiveApiError ? err.status : 0;
    if (status === 410) {
      this.over('over');
      return null;
    }
    if (status === 404) {
      // The server restarted: reopen the same link and send everything again.
      try {
        await this.deps.api.start(hostKey);
        this.beginSync();
        this.retryMs = RETRY_MS;
        return 0;
      } catch (e) {
        const code = e instanceof LiveApiError ? e.status : 0;
        if (code === 410) {
          this.over('over');
          return null;
        }
        if (code === 401) {
          if (!this.record?.stopping) this.show({ ...this.view, phase: 'passcode', viewers: 0 });
          return RETRY_MAX_MS;
        }
      }
    }
    if (!this.record?.stopping) this.show({ ...this.view, phase: 'reconnecting', viewers: 0 });
    return this.backOff();
  }
}
