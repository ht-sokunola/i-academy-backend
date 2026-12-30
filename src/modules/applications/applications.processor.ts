import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { APPLICATIONS_QUEUE, JOB_ASSESSMENT_NOTICES } from '../../core/queue/queue.constants';
import { AssessmentNoticesService } from './assessment-notices.service';

/** An applicant hears about a marked attempt or a passed deadline within this long. */
const NOTICES_EVERY_MS = 5 * 60_000;

/** Consumes `applications`: the reminder, expired and results emails for entry tests. */
@Processor(APPLICATIONS_QUEUE, { concurrency: 1 })
export class ApplicationsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(ApplicationsProcessor.name);

  constructor(
    @InjectQueue(APPLICATIONS_QUEUE) private readonly queue: Queue,
    private readonly notices: AssessmentNoticesService,
    private readonly cls: ClsService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      JOB_ASSESSMENT_NOTICES,
      { every: NOTICES_EVERY_MS },
      { name: JOB_ASSESSMENT_NOTICES },
    );
  }

  async process(job: Job): Promise<number | string> {
    if (job.name === JOB_ASSESSMENT_NOTICES) {
      const counts = await this.cls.run(() => this.notices.sweep());
      return counts.reminder + counts.expired + counts.graded;
    }
    return 'ignored';
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn(
      { jobId: job?.id, name: job?.name, err: err.message },
      'Application job failed',
    );
  }
}
