import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { JOB_OUTBOX_SWEEP, MAINTENANCE_QUEUE } from '../../core/queue/queue.constants';
import { EmailOutboxRepository } from './email-outbox.repository';
import { EmailOutbox } from './email-outbox.service';

const QUEUED_GRACE_MS = 2 * 60_000;
const SENDING_STALE_MS = 10 * 60_000;

/**
 * Every minute, re-dispatch outbox rows that were committed but never sent. Uses a
 * BullMQ job scheduler, so exactly one worker runs it even with several replicas.
 */
@Injectable()
@Processor(MAINTENANCE_QUEUE, { concurrency: 1 })
export class OutboxSweeper extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(OutboxSweeper.name);

  constructor(
    @InjectQueue(MAINTENANCE_QUEUE) private readonly maintenance: Queue,
    private readonly repo: EmailOutboxRepository,
    private readonly outbox: EmailOutbox,
    private readonly cls: ClsService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.maintenance.upsertJobScheduler(
      JOB_OUTBOX_SWEEP,
      { every: 60_000 },
      { name: JOB_OUTBOX_SWEEP },
    );
  }

  async process(job: Job): Promise<number> {
    if (job.name !== JOB_OUTBOX_SWEEP) return 0;
    return this.cls.run(() => this.sweep());
  }

  async sweep(): Promise<number> {
    const now = Date.now();
    const stuck = await this.repo.findStuck(
      new Date(now - QUEUED_GRACE_MS),
      new Date(now - SENDING_STALE_MS),
      500,
    );
    if (stuck.length) {
      this.logger.warn({ count: stuck.length }, 'Re-dispatching stuck outbox messages');
      await this.outbox.dispatch(stuck.map((s) => s.id));
    }
    return stuck.length;
  }
}
