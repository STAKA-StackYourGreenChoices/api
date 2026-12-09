import { Injectable, Logger } from '@nestjs/common';

/**
 * A tiny in-process job queue: jobs run one at a time in the background,
 * after the request that queued them has answered. When the BullMQ module
 * from the platform foundations lands, it replaces this with a real queue;
 * the PENDING rows it leaves behind are swept again on start-up meanwhile.
 */
@Injectable()
export class AnalysisQueue {
  private readonly logger = new Logger(AnalysisQueue.name);
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  push(name: string, job: () => Promise<void>): void {
    this.pending += 1;
    this.tail = this.tail
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
      .then(job)
      .catch((error: unknown) =>
        this.logger.error(
          `${name} failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        this.pending -= 1;
      });
  }

  /** Resolves when every queued job has finished (used by tests and shutdown). */
  async drain(): Promise<void> {
    while (this.pending > 0) await this.tail;
  }

  get size() {
    return this.pending;
  }
}
