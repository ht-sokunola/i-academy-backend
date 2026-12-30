import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { CLOCK, Clock } from '../../core/clock/clock';
import {
  ASSESSMENTS_QUEUE,
  JOB_ASSESSMENT_SWEEP,
  JOB_GENERATE_ASSESSMENT,
  JOB_PROVISION_COHORT,
  JOB_PROVISION_SWEEP,
} from '../../core/queue/queue.constants';
import { AssessmentGenerationService } from './assessment-generation.service';
import { AssessmentProvisioningService } from './assessment-provisioning.service';
import { AssessmentsService } from './assessments.service';
import { SessionsService } from './sessions.service';

/** A generation request this old with no job behind it was committed but never queued. */
const UNQUEUED_AFTER_MS = 2 * 60_000;

/** How often every active cohort is checked for a track with no open entry test. */
const PROVISION_SWEEP_MS = 10 * 60_000;

/**
 * Consumes `assessments`: writes the questions for new assessments, opens entry tests for
 * active cohorts and, every minute, ends attempts whose time ran out and re-queues generation
 * requests that never reached the queue. Two generations at a time keeps the model's rate
 * limit comfortable.
 */
@Processor(ASSESSMENTS_QUEUE, { concurrency: 2 })
export class AssessmentsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(AssessmentsProcessor.name);

  constructor(
    @InjectQueue(ASSESSMENTS_QUEUE) private readonly queue: Queue,
    private readonly generation: AssessmentGenerationService,
    private readonly provisioning: AssessmentProvisioningService,
    private readonly assessments: AssessmentsService,
    private readonly sessions: SessionsService,
    private readonly cls: ClsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      JOB_ASSESSMENT_SWEEP,
      { every: 60_000 },
      { name: JOB_ASSESSMENT_SWEEP },
    );
    await this.queue.upsertJobScheduler(
      JOB_PROVISION_SWEEP,
      { every: PROVISION_SWEEP_MS },
      { name: JOB_PROVISION_SWEEP },
    );
  }

  async process(job: Job<{ taskId?: string; cohortId?: string }>): Promise<string | number> {
    if (job.name === JOB_GENERATE_ASSESSMENT && job.data.taskId) {
      const taskId = job.data.taskId;
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return this.cls.run(() => this.generate(taskId, finalAttempt));
    }
    if (job.name === JOB_PROVISION_COHORT && job.data.cohortId) {
      const cohortId = job.data.cohortId;
      const outcomes = await this.cls.run(() => this.provisioning.provisionCohort(cohortId));
      return outcomes.length;
    }
    if (job.name === JOB_PROVISION_SWEEP) {
      return this.cls.run(() => this.provisioning.provisionActive());
    }
    if (job.name === JOB_ASSESSMENT_SWEEP) return this.cls.run(() => this.sweep());
    return 'ignored';
  }

  /** Writes the questions; an entry test made for a cohort is then opened to its applicants. */
  private async generate(taskId: string, finalAttempt: boolean): Promise<string> {
    const result = await this.generation.run(taskId, finalAttempt);
    if (result !== 'skipped') {
      try {
        const cohortId = await this.provisioning.cohortOfTask(taskId);
        if (cohortId) await this.provisioning.provisionCohort(cohortId);
      } catch (err) {
        // The questions are stored; the repair pass opens the test if this step failed.
        this.logger.error({ err, taskId }, 'Could not open the entry test after generation');
      }
    }
    return result;
  }

  private async sweep(): Promise<number> {
    const ended = await this.sessions.sweep();
    const unqueued = await this.generation.findUnqueued(
      new Date(this.clock.now().getTime() - UNQUEUED_AFTER_MS),
      100,
    );
    if (unqueued.length) {
      this.logger.warn({ count: unqueued.length }, 'Re-queueing generation requests');
      await this.assessments.enqueueGeneration(unqueued);
    }
    return ended + unqueued.length;
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, err: Error): void {
    this.logger.warn(
      { jobId: job?.id, name: job?.name, attempts: job?.attemptsMade, err: err.message },
      'Assessment job failed',
    );
  }
}
