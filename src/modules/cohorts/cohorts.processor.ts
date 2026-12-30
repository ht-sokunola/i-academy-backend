import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { COHORTS_QUEUE, JOB_CLOSE_EXPIRED_APPLICATIONS } from '../../core/queue/queue.constants';
import { CohortsService } from './cohorts.service';

/** A cohort stops taking applications within this long of its closing date. */
const CLOSE_EVERY_MS = 5 * 60_000;

/** Consumes `cohorts`: closes applications whose deadline has passed. */
@Processor(COHORTS_QUEUE, { concurrency: 1 })
export class CohortsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(CohortsProcessor.name);

  constructor(
    @InjectQueue(COHORTS_QUEUE) private readonly queue: Queue,
    private readonly cohorts: CohortsService,
    private readonly cls: ClsService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      JOB_CLOSE_EXPIRED_APPLICATIONS,
      { every: CLOSE_EVERY_MS },
      { name: JOB_CLOSE_EXPIRED_APPLICATIONS },
    );
  }

  async process(job: Job): Promise<number | string> {
    if (job.name === JOB_CLOSE_EXPIRED_APPLICATIONS) {
      return this.cls.run(() => this.cohorts.closeExpiredApplications());
    }
    return 'ignored';
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn({ jobId: job?.id, name: job?.name, err: err.message }, 'Cohort job failed');
  }
}
