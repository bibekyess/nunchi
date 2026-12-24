interface Waiting {
  priority: number;
  start: () => void;
}

/**
 * Runs one task at a time. When it finishes, the waiting task with the lowest `priority` number
 * goes next, in arrival order among equals.
 */
export class PriorityQueue {
  private readonly waiting: Waiting[] = [];
  private busy = false;

  /** `signal` takes a waiting task out of the queue; a running one has to stop itself. */
  async run<T>(priority: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.busy) await this.turn(priority, signal);
    this.busy = true;
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next.start();
      else this.busy = false;
    }
  }

  private turn(priority: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(signal!.reason);
      };
      const entry: Waiting = {
        priority,
        start: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const after = this.waiting.findIndex((w) => w.priority > priority);
      this.waiting.splice(after < 0 ? this.waiting.length : after, 0, entry);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
