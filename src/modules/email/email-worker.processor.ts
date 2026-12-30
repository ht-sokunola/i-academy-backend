import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import type { EmailConfig } from '../../config';
import { EMAIL_DISPATCH_QUEUE, JOB_SEND_EMAIL } from '../../core/queue/queue.constants';
import { EmailDispatchService } from './email-dispatch.service';

/**
 * Consumes `email-dispatch`. Concurrency and the rate limit come from config
 * (`EMAIL_CONCURRENCY`, `EMAIL_RATE_PER_SECOND`) so they can match the chosen provider's send
 * limit; the decorator values are only the safe defaults until bootstrap applies them.
 */
@Processor(EMAIL_DISPATCH_QUEUE, { concurrency: 5, limiter: { max: 10, duration: 1_000 } })
export class EmailDispatchProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(EmailDispatchProcessor.name);

  constructor(
    private readonly dispatcher: EmailDispatchService,
    private readonly cls: ClsService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    const { concurrency, ratePerSecond } = this.config.getOrThrow<EmailConfig>('email');
    // BullMQ reads both per fetch, so changing them before the first job is safe.
    this.worker.concurrency = concurrency;
    this.worker.opts.limiter = { max: ratePerSecond, duration: 1_000 };
    this.logger.log(`Email worker: concurrency ${concurrency}, ≤ ${ratePerSecond} emails/s`);
  }

  async process(job: Job<{ id: string }>): Promise<string> {
    if (job.name !== JOB_SEND_EMAIL) return 'ignored';
    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    return this.cls.run(() => this.dispatcher.dispatch(job.data.id, finalAttempt));
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn(
      { jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
      'Email job failed',
    );
  }
}
