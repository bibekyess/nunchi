import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
  MAX_LIVE_MS,
  READABLE_MS,
  type GoneReason,
  type LiveEvent,
  type LiveLine,
  type LiveMeta,
  type PublishBody,
  type PublishResponse,
  type StartResponse,
} from '@/lib/live/contract';

/**
 * Live sessions: the host's browser publishes its transcript here and viewers read it. Kept in
 * this process's memory only, so a restart forgets everything (the host then sends it again) and
 * the app must run as a single server process.
 */

export interface RelayLimits {
  sessions: number;
  viewersPerSession: number;
  viewers: number;
  /** Longest transcript kept; the oldest lines go first. A dense two-hour meeting is ~180,000. */
  chars: number;
  lines: number;
  /** Unsent bytes a slow viewer may pile up beyond its first snapshot before it is cut off. */
  viewerBacklog: number;
  /** Stopped and expired codes remembered, so a stray host tab can't bring one back. */
  tombstones: number;
}

export const RELAY_LIMITS: RelayLimits = {
  sessions: 20,
  viewersPerSession: 100,
  viewers: 300,
  chars: 600_000,
  lines: 5_000,
  viewerBacklog: 1024 * 1024,
  tombstones: 1_000,
};

/** How often expiry, silent hosts and keep-alives are checked. */
export const SWEEP_MS = 5_000;
/** Viewers hear something at least this often, so they can tell a dead connection. */
export const PING_MS = 15_000;

/**
 * A host sends something every 10 s. Browsers slow the timers of a hidden tab that isn't
 * recording to once a minute, so only a recording host is called away sooner.
 */
const SILENT_MS = { listening: 30_000, other: 90_000 };

/** Rough cost of a line's ids and flags, so thousands of empty lines count too. */
const LINE_OVERHEAD = 100;

export type RelayError = 'not_found' | 'gone' | 'full';

interface Viewer {
  controller: ReadableStreamDefaultController<Uint8Array>;
  close: () => void;
}

interface Broadcast {
  code: string;
  createdAt: number;
  lastHostAt: number;
  /** Set until the host has sent its whole transcript once: there is nothing to show yet. */
  fresh: boolean;
  n: number;
  title: string;
  mode: PublishBody['mode'];
  status: PublishBody['status'];
  endedAt?: number;
  hostAway: boolean;
  trimmed: boolean;
  liveDraft: string;
  summary?: string;
  lines: Map<string, LiveLine>;
  chars: number;
  /** During a full sync: lines the host hasn't sent again yet. */
  stale: Set<string> | null;
  viewers: Set<Viewer>;
}

/** The viewers' code follows from the host's key, so only the key's owner can claim a code. */
export function codeOf(hostKey: string): string {
  return createHash('sha256').update(`nunchi-live:${hostKey}`).digest('base64url').slice(0, 22);
}

const encoder = new TextEncoder();
const encode = (event: LiveEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

const costOf = (l: LiveLine) =>
  LINE_OVERHEAD +
  (l.sourceText?.length ?? 0) +
  (l.translation?.length ?? 0) +
  (l.draft?.length ?? 0);

/** A skipped line was judged not to be speech: viewers only learn that it is gone. */
const publicLine = (l: LiveLine): LiveLine =>
  l.status === 'skipped'
    ? { id: l.id, seq: l.seq, durationMs: l.durationMs, status: 'skipped' }
    : l;

export class Relay {
  private readonly broadcasts = new Map<string, Broadcast>();
  private readonly tombstones = new Set<string>();
  /** Codes stopped while unknown here. Kept apart: anyone can send these, so they are capped alone. */
  private readonly unknownStops = new Set<string>();
  private viewerCount = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPingAt = 0;

  constructor(
    private readonly limits: RelayLimits = RELAY_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Opens a live session, or finds (after a restart: reopens) the one `hostKey` belongs to. */
  start(hostKey?: string): StartResponse | { error: RelayError } {
    this.sweep();
    const key = hostKey ?? randomBytes(32).toString('base64url');
    const code = codeOf(key);
    if (this.broadcasts.has(code)) return { hostKey: key, code };
    if (this.missing(code) === 'gone') return { error: 'gone' };
    if (this.broadcasts.size >= this.limits.sessions) return { error: 'full' };
    const at = this.now();
    this.broadcasts.set(code, {
      code,
      createdAt: at,
      lastHostAt: at,
      // Only a reopened session has viewers who already hold more than its first updates.
      fresh: hostKey !== undefined,
      n: 0,
      title: '',
      mode: { source: 'auto', target: 'en' },
      status: 'waiting',
      hostAway: false,
      trimmed: false,
      liveDraft: '',
      lines: new Map(),
      chars: 0,
      stale: null,
      viewers: new Set(),
    });
    this.startTimer();
    return { hostKey: key, code };
  }

  publish(hostKey: string, body: PublishBody): PublishResponse | { error: RelayError } {
    this.sweep();
    const code = codeOf(hostKey);
    const b = this.broadcasts.get(code);
    if (!b) return { error: this.missing(code) };
    if (body.n <= b.n) return { viewers: b.viewers.size, accepted: false, n: b.n };

    const at = this.now();
    const metaBefore = JSON.stringify(this.meta(b, 0));
    b.n = body.n;
    b.lastHostAt = at;
    b.hostAway = body.away ?? false;
    b.title = body.title;
    b.mode = body.mode;
    b.status = body.status;
    if (body.status !== 'ended') b.endedAt = undefined;
    // The hour counts from the first word of the end; later updates (a summary) don't extend it.
    else b.endedAt ??= at - Math.min(body.endedMsAgo ?? 0, READABLE_MS);

    const update: Extract<LiveEvent, { type: 'update' }> = { type: 'update' };
    if (body.syncBegin) b.stale = new Set(b.lines.keys());
    const changed = body.lines.map(publicLine).filter((line) => this.put(b, line));
    const removed: string[] = [];
    if (body.syncEnd && b.stale) {
      for (const id of b.stale) this.drop(b, id, removed);
      b.stale = null;
    }
    // A host that leaves halfway won't finish: part of the transcript is better than none.
    if (!b.stale || body.away) b.fresh = false;
    this.trim(b, removed);
    const lines = changed.filter((l) => b.lines.has(l.id));
    if (lines.length) update.lines = lines;
    if (removed.length) update.removed = removed;
    if (body.liveDraft !== b.liveDraft) update.liveDraft = b.liveDraft = body.liveDraft;
    if (body.summary !== undefined && body.summary !== b.summary) {
      update.summary = b.summary = body.summary;
    }
    if (JSON.stringify(this.meta(b, 0)) !== metaBefore) update.meta = this.meta(b);
    if (Object.keys(update).length > 1) this.send(b, update);
    this.sweep(); // an `ended` older than the hour is over at once
    return { viewers: b.viewers.size, accepted: true, n: b.n };
  }

  /** Ends access at once and forgets the transcript. False when there was nothing to stop. */
  stop(hostKey: string): boolean {
    const code = codeOf(hostKey);
    const b = this.broadcasts.get(code);
    if (!b) {
      // Forgotten in a restart: another tab of the host must not bring it back.
      if (!this.tombstones.has(code)) this.bury(this.unknownStops, code);
      return false;
    }
    this.remove(b, 'stopped');
    return true;
  }

  /** Everything so far as one event, then updates until the session or the reader goes away. */
  watch(code: string, signal?: AbortSignal): ReadableStream<Uint8Array> | { error: RelayError } {
    this.sweep();
    const b = this.broadcasts.get(code);
    if (!b) return { error: this.missing(code) };
    // Just reopened after a restart: viewers keep what they have until the host has caught up.
    if (b.fresh) return { error: 'not_found' };
    if (
      b.viewers.size >= this.limits.viewersPerSession ||
      this.viewerCount >= this.limits.viewers
    ) {
      return { error: 'full' };
    }
    const snapshot = encode({
      type: 'snapshot',
      meta: this.meta(b),
      lines: [...b.lines.values()].sort((x, y) => x.seq - y.seq),
      liveDraft: b.liveDraft,
      summary: b.summary,
    });
    let close = () => {};
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          let open = true;
          const viewer: Viewer = {
            controller,
            close: () => {
              if (!open) return;
              open = false;
              b.viewers.delete(viewer);
              this.viewerCount--;
              signal?.removeEventListener('abort', viewer.close);
              try {
                controller.close();
              } catch {
                // already closed by the reader
              }
            },
          };
          close = viewer.close;
          b.viewers.add(viewer);
          this.viewerCount++;
          controller.enqueue(snapshot);
          signal?.addEventListener('abort', viewer.close, { once: true });
          if (signal?.aborted) viewer.close();
        },
        cancel: () => close(),
      },
      new ByteLengthQueuingStrategy({
        highWaterMark: snapshot.byteLength + this.limits.viewerBacklog,
      }),
    );
  }

  /** Expires sessions, notices silent hosts and keeps connections alive. */
  sweep(): void {
    const at = this.now();
    const ping = at - this.lastPingAt >= PING_MS;
    if (ping) this.lastPingAt = at;
    for (const b of [...this.broadcasts.values()]) {
      if (at >= this.expiresAt(b)) {
        this.remove(b, 'expired');
        continue;
      }
      const limit = b.status === 'listening' ? SILENT_MS.listening : SILENT_MS.other;
      if (!b.hostAway && at - b.lastHostAt > limit) {
        b.hostAway = true;
        b.liveDraft = '';
        this.send(b, { type: 'update', meta: this.meta(b), liveDraft: '' });
      } else if (ping) {
        this.send(b, { type: 'ping' });
      }
    }
    if (this.broadcasts.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private expiresAt(b: Broadcast): number {
    return Math.min(b.createdAt + MAX_LIVE_MS, (b.endedAt ?? b.lastHostAt) + READABLE_MS);
  }

  private missing(code: string): RelayError {
    return this.tombstones.has(code) || this.unknownStops.has(code) ? 'gone' : 'not_found';
  }

  private meta(b: Broadcast, at = this.now()): LiveMeta {
    return {
      title: b.title,
      mode: b.mode,
      status: b.status,
      hostAway: b.hostAway,
      trimmed: b.trimmed,
      ...(b.endedAt !== undefined && { readableMs: Math.max(0, this.expiresAt(b) - at) }),
    };
  }

  /** Stores a line; false when nothing changed. */
  private put(b: Broadcast, line: LiveLine): boolean {
    b.stale?.delete(line.id);
    const old = b.lines.get(line.id);
    if (old && JSON.stringify(old) === JSON.stringify(line)) return false;
    b.chars += costOf(line) - (old ? costOf(old) : 0);
    b.lines.set(line.id, line);
    return true;
  }

  private drop(b: Broadcast, id: string, removed: string[]) {
    const line = b.lines.get(id);
    if (!line) return;
    b.chars -= costOf(line);
    b.lines.delete(id);
    removed.push(id);
  }

  /** Drops the oldest lines until the transcript fits. */
  private trim(b: Broadcast, removed: string[]) {
    if (b.chars <= this.limits.chars && b.lines.size <= this.limits.lines) return;
    b.trimmed = true;
    for (const line of [...b.lines.values()].sort((x, y) => x.seq - y.seq)) {
      if (b.chars <= this.limits.chars && b.lines.size <= this.limits.lines) return;
      this.drop(b, line.id, removed);
    }
  }

  private send(b: Broadcast, event: LiveEvent) {
    if (b.viewers.size === 0) return;
    const bytes = encode(event);
    for (const viewer of [...b.viewers]) {
      // Too far behind: cut it off. It reconnects and gets a fresh snapshot.
      if ((viewer.controller.desiredSize ?? 0) < bytes.byteLength) viewer.close();
      else viewer.controller.enqueue(bytes);
    }
  }

  private remove(b: Broadcast, reason: GoneReason) {
    this.broadcasts.delete(b.code);
    this.bury(this.tombstones, b.code);
    this.send(b, { type: 'gone', reason });
    for (const viewer of [...b.viewers]) viewer.close();
  }

  private bury(codes: Set<string>, code: string) {
    codes.add(code);
    if (codes.size > this.limits.tombstones) codes.delete(codes.values().next().value!);
  }

  private startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  /** Test hook: forget everything, as a restart would. */
  reset() {
    for (const b of this.broadcasts.values()) for (const v of [...b.viewers]) v.close();
    this.broadcasts.clear();
    this.tombstones.clear();
    this.unknownStops.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// Route bundles (and dev reloads) may each load their own copy of this module; they must share
// one relay.
const holder = globalThis as typeof globalThis & { __nunchiRelay?: Relay };

export function getRelay(): Relay {
  return (holder.__nunchiRelay ??= new Relay());
}
