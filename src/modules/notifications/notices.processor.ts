import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import {
  JOB_MEETING_REMINDERS,
  JOB_STUDENT_ASSESSMENT_NOTICES,
  NOTICES_QUEUE,
} from '../../core/queue/queue.constants';
import { MeetingReminders } from './meeting-reminders.service';
import { StudentAssessmentNotices } from './student-assessment-notices.service';

/** A reminder is at most this late. */
const REMINDERS_EVERY_MS = 60_000;
/** A student hears that an assessment opened, or was marked, within this long. */
const ASSESSMENT_NOTICES_EVERY_MS = 5 * 60_000;

/**
 * Consumes `notices`: the emails sent on a timer and not by a request. Job schedulers, so
 * one worker runs each pass even with several replicas; the passes are safe to repeat anyway.
 */
@Processor(NOTICES_QUEUE, { concurrency: 1 })
export class NoticesProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(NoticesProcessor.name);

  constructor(
    @InjectQueue(NOTICES_QUEUE) private readonly queue: Queue,
    private readonly reminders: MeetingReminders,
    private readonly assessments: StudentAssessmentNotices,
    private readonly cls: ClsService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      JOB_MEETING_REMINDERS,
      { every: REMINDERS_EVERY_MS },
      { name: JOB_MEETING_REMINDERS },
    );
    await this.queue.upsertJobScheduler(
      JOB_STUDENT_ASSESSMENT_NOTICES,
      { every: ASSESSMENT_NOTICES_EVERY_MS },
      { name: JOB_STUDENT_ASSESSMENT_NOTICES },
    );
  }

  async process(job: Job): Promise<number | string> {
    if (job.name === JOB_MEETING_REMINDERS) {
      return this.cls.run(() => this.reminders.sweep());
    }
    if (job.name === JOB_STUDENT_ASSESSMENT_NOTICES) {
      const counts = await this.cls.run(() => this.assessments.sweep());
      return counts.assigned + counts.reminder + counts.expired + counts.graded;
    }
    return 'ignored';
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn({ jobId: job?.id, name: job?.name, err: err.message }, 'Notice job failed');
  }
}
