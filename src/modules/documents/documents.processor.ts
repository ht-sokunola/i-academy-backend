import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import type { DocumentsConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { DocumentVerificationRunner } from './document-verification.runner';
import { DOCUMENTS_QUEUE, JOB_DOCUMENT_SWEEP, JOB_READ_DOCUMENT } from './documents.constants';
import { DocumentsService } from './documents.service';

/** A request this old with no job behind it was recorded but never queued. */
const UNQUEUED_AFTER_MS = 2 * 60_000;
/** Marked documents picked up per sweep, so a backlog drains steadily. */
const MARKED_PER_SWEEP = 25;

/**
 * Consumes `documents`: reads and checks one document per job and, every minute, re-queues
 * requests that never reached the queue. Two at a time keeps the provider's rate limit
 * comfortable.
 */
@Processor(DOCUMENTS_QUEUE, { concurrency: 2 })
export class DocumentsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(DocumentsProcessor.name);
  private readonly auto: boolean;

  constructor(
    @InjectQueue(DOCUMENTS_QUEUE) private readonly queue: Queue,
    private readonly runner: DocumentVerificationRunner,
    private readonly documents: DocumentsService,
    private readonly cls: ClsService,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super();
    this.auto = config.getOrThrow<DocumentsConfig>('documents').autoVerify;
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      JOB_DOCUMENT_SWEEP,
      { every: 60_000 },
      { name: JOB_DOCUMENT_SWEEP },
    );
  }

  async process(job: Job<{ taskId?: string }>): Promise<string | number> {
    if (job.name === JOB_READ_DOCUMENT && job.data.taskId) {
      const taskId = job.data.taskId;
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return this.cls.run(() => this.runner.run(taskId, finalAttempt));
    }
    if (job.name === JOB_DOCUMENT_SWEEP) return this.cls.run(() => this.sweep());
    return 'ignored';
  }

  private async sweep(): Promise<number> {
    const unqueued = await this.runner.findUnqueued(
      new Date(this.clock.now().getTime() - UNQUEUED_AFTER_MS),
      100,
    );
    if (unqueued.length) {
      this.logger.warn({ count: unqueued.length }, 'Re-queueing document checks');
      await this.documents.enqueue(unqueued);
    }
    const marked = this.auto ? await this.runner.queueMarked(MARKED_PER_SWEEP) : 0;
    return unqueued.length + marked;
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn(
      { jobId: job?.id, name: job?.name, attempts: job?.attemptsMade, err: err.message },
      'Document job failed',
    );
  }
}
