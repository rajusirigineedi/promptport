import { BridgeError } from "./errors.ts";

interface Waiter {
  start(): void;
}

// FIFO hand-off. Cancellation removes a waiting job before it can spawn a CLI.
export class Queue {
  readonly limit: number;
  readonly capacity: number;
  private active = 0;
  private waiting: Waiter[] = [];

  constructor(limit: number, capacity: number) {
    this.limit = limit;
    this.capacity = capacity;
  }

  private acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.capacity)
      throw new BridgeError(429, "queue_full", "Local queue is full. Try again later.");
    return new Promise<void>((resolve, reject) => {
      const cancel = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(signal.reason);
      };
      const waiter = {
        start: () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
      };
      this.waiting.push(waiter);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  async run<T>(signal: AbortSignal, job: () => Promise<T>, onStart?: (queueMs: number) => void) {
    const queued = performance.now();
    await this.acquire(signal);
    try {
      signal.throwIfAborted();
      onStart?.(Math.round(performance.now() - queued));
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next.start();
      else this.active--;
    }
  }
}
