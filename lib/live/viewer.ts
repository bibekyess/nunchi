import { parseSse } from '@/lib/core/openai-compatible';
import { EngineError } from '@/lib/errors';
import { withIdleTimeout } from '@/lib/util/streams';
import {
  LIVE_CODE_HEADER,
  LIVE_PATHS,
  liveEventSchema,
  type GoneReason,
  type LiveEvent,
} from './contract';

/** The server says something every 15 s; longer silence means the connection is dead. */
export const VIEWER_IDLE_MS = 40_000;
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 10_000;
/**
 * After a server restart the link is unknown until the host reconnects, so a viewer who was
 * already watching waits this long before believing it.
 */
export const MISSING_GRACE_MS = 3 * 60_000;

export type ViewerPhase =
  | 'connecting'
  | 'open'
  | 'reconnecting' // was open; what is on screen stays
  | 'missing' // no such live session
  | 'full'
  | GoneReason;

export interface ViewerDeps {
  code: string;
  onPhase: (phase: ViewerPhase) => void;
  onEvent: (event: Extract<LiveEvent, { type: 'snapshot' | 'update' }>) => void;
  fetch?: typeof fetch;
  now?: () => number;
  /** 0 to 1; spreads out viewers who lost the server at the same moment. */
  random?: () => number;
}

/** Reads one live session and reconnects until it is over. Every connection starts afresh. */
export class LiveViewer {
  private readonly stopped = new AbortController();
  private phase: ViewerPhase = 'connecting';
  private wasOpen = false;
  private missingSince: number | null = null;
  private failures = 0;
  /** Ends the current wait between attempts. */
  private skipWait: (() => void) | null = null;

  constructor(private readonly deps: ViewerDeps) {
    void this.run();
  }

  /** Try again now: the network is back or the page is visible again. */
  wake(): void {
    this.failures = 0;
    this.skipWait?.();
  }

  dispose(): void {
    this.stopped.abort();
    this.skipWait?.();
  }

  private show(phase: ViewerPhase) {
    if (this.stopped.signal.aborted || phase === this.phase) return;
    this.phase = phase;
    this.deps.onPhase(phase);
  }

  private async run() {
    while (!this.stopped.signal.aborted) {
      let over: ViewerPhase | null = null;
      try {
        over = await this.connect();
      } catch {
        // Network error, dead connection or an answer we can't read: try again.
        this.show(this.wasOpen ? 'reconnecting' : 'connecting');
      }
      if (over) {
        this.show(over);
        return;
      }
      if (this.stopped.signal.aborted) return;
      const wait = Math.min(RETRY_MS * 2 ** this.failures++, RETRY_MAX_MS);
      await this.pause(wait * (0.5 + 0.5 * (this.deps.random ?? Math.random)()));
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.skipWait = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.skipWait = done;
    });
  }

  /** One connection. Returns the final phase when the session is over, null to reconnect. */
  private async connect(): Promise<ViewerPhase | null> {
    const own = new AbortController();
    const signal = AbortSignal.any([own.signal, this.stopped.signal]);
    const answer = setTimeout(() => own.abort(), VIEWER_IDLE_MS);
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(LIVE_PATHS.watch, {
        headers: { [LIVE_CODE_HEADER]: this.deps.code },
        cache: 'no-store',
        signal,
      });
    } finally {
      clearTimeout(answer);
    }
    if (!res.ok || !res.body) {
      own.abort(); // the body isn't needed
      return this.refused(res.status);
    }
    const events = withIdleTimeout(parseSse(res.body), VIEWER_IDLE_MS, {
      signal,
      onTimeout: () => own.abort(),
      error: () => new EngineError('timeout', 'The live connection went quiet.'),
    });
    try {
      for await (const data of events) {
        const event = liveEventSchema.parse(JSON.parse(data));
        if (this.stopped.signal.aborted) return null;
        if (event.type === 'gone') return event.reason;
        if (event.type === 'ping') continue;
        this.deps.onEvent(event);
        if (event.type === 'snapshot') {
          this.wasOpen = true;
          this.failures = 0;
          this.missingSince = null;
          this.show('open');
        }
      }
    } finally {
      own.abort();
    }
    this.show('reconnecting');
    return null;
  }

  private refused(status: number): ViewerPhase | null {
    // The server remembers only for a while whether it was stopped or expired.
    if (status === 410) return 'expired';
    if (status === 404) {
      const now = (this.deps.now ?? Date.now)();
      this.missingSince ??= now;
      if (!this.wasOpen || now - this.missingSince > MISSING_GRACE_MS) return 'missing';
    }
    this.show(this.wasOpen ? 'reconnecting' : status === 503 ? 'full' : 'connecting');
    return null;
  }
}
