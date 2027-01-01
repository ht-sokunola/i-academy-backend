import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Queue } from 'bullmq';
import type { AssessmentConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ASSESSMENTS_QUEUE, JOB_PROVISION_COHORT } from '../../core/queue/queue.constants';
import {
  ApplicationNoticeKind,
  AssessmentDistributionStatus,
  AssessmentStatus,
  AssessmentTargetType,
  CohortStatus,
} from '../../generated/prisma/enums';
import { applicationsCloseAt } from '../cohorts/cohort-dates';
import { AssessmentsService } from './assessments.service';
import { APPLICATION_VARIANT, DistributionsService } from './distributions.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** With no usable dates on the cohort, the entry test stays open this long. */
const FALLBACK_WINDOW_DAYS = 30;
/** After this many failed generations for one track in a day, wait for a person to look. */
const MAX_FAILURES_PER_DAY = 3;
const MAX_FOCUS_AREAS = 10;

export type TrackOutcome = {
  track: string;
  action: 'open' | 'opened' | 'generating' | 'waiting' | 'left' | 'gave-up';
  detail?: string;
};

interface Window {
  from: Date;
  until: Date;
}

/**
 * Keeps one open entry test per track of the active cohort, and of an upcoming one that is taking
 * applications, so an applicant never reaches the assessment step and finds nothing there. It
 * runs when a cohort is activated, opens for applications or has its tracks changed, when a generation it asked for finishes, and as a periodic repair pass.
 * Every run looks at what exists and does only the missing step, so repeating it is harmless.
 */
@Injectable()
export class AssessmentProvisioningService extends PrismaRepository {
  private readonly logger = new Logger(AssessmentProvisioningService.name);
  private readonly settings: AssessmentConfig['autogen'];

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @InjectQueue(ASSESSMENTS_QUEUE) private readonly queue: Queue,
    private readonly assessments: AssessmentsService,
    private readonly distributions: DistributionsService,
    config: ConfigService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
    this.settings = config.getOrThrow<AssessmentConfig>('assessment').autogen;
  }

  /**
   * Call after the cohort change has committed. A queue failure is logged, not thrown: it must
   * not undo the cohort change, and the repair pass reaches the cohort anyway.
   */
  async enqueue(cohortId: string): Promise<void> {
    if (!this.settings.enabled) return;
    try {
      await this.queue.add(
        JOB_PROVISION_COHORT,
        { cohortId },
        // One pending job per cohort, however many times it is asked for.
        { jobId: `provision-${cohortId}`, removeOnComplete: true, removeOnFail: true },
      );
    } catch (err) {
      this.logger.error({ err, cohortId }, 'Could not queue entry-test provisioning');
    }
  }

  async provisionCohort(cohortId: string): Promise<TrackOutcome[]> {
    if (!this.settings.enabled) return [];
    const { outcomes, taskIds } = await this.plan(cohortId);
    await this.assessments.enqueueGeneration(taskIds);
    const changed = outcomes.filter((o) => o.action !== 'open' && o.action !== 'waiting');
    if (changed.length) this.logger.log({ cohortId, outcomes }, 'Entry tests provisioned');
    return outcomes;
  }

  /** The repair pass: every cohort that needs entry tests, one after the other. */
  async provisionActive(): Promise<number> {
    if (!this.settings.enabled) return 0;
    const cohorts = await this.db.cohort.findMany({
      where: {
        OR: [
          { status: CohortStatus.ACTIVE },
          { status: CohortStatus.UPCOMING, acceptingApplications: true },
        ],
      },
      select: { id: true },
    });
    for (const { id } of cohorts) {
      try {
        await this.provisionCohort(id);
      } catch (err) {
        this.logger.error({ err, cohortId: id }, 'Entry-test provisioning failed for a cohort');
      }
    }
    return cohorts.length;
  }

  /**
   * Moves the entry tests already given out to the cohort's new dates. Ones a person made or
   * closed keep their own. A later closing time lets the reminder go out again, with the new date.
   */
  async moveWindow(cohortId: string, window: Window): Promise<void> {
    const where = {
      cohortId,
      createdById: null,
      status: AssessmentDistributionStatus.ACTIVE,
      assessment: { variant: APPLICATION_VARIANT },
    };
    const extended = await this.db.assessmentDistribution.count({
      where: { ...where, availableUntil: { lt: window.until } },
    });
    await this.db.assessmentDistribution.updateMany({
      where,
      data: { availableFrom: window.from, availableUntil: window.until },
    });
    if (extended && window.until > this.clock.now()) {
      await this.db.applicationNotice.deleteMany({
        where: {
          application: { cohortId },
          kind: {
            in: [
              ApplicationNoticeKind.ASSESSMENT_REMINDER,
              ApplicationNoticeKind.ASSESSMENT_EXPIRED,
            ],
          },
        },
      });
    }
  }

  /** The cohort a finished generation belongs to, when it was an entry test for one. */
  async cohortOfTask(taskId: string): Promise<string | null> {
    const task = await this.db.assessmentTask.findUnique({
      where: { id: taskId },
      select: { assessmentId: true },
    });
    if (!task?.assessmentId) return null;
    const assessment = await this.db.assessment.findUnique({
      where: { id: task.assessmentId },
      select: { cohortId: true, trackId: true, variant: true },
    });
    return assessment?.variant === APPLICATION_VARIANT && assessment.trackId
      ? assessment.cohortId
      : null;
  }

  @Transactional()
  private async plan(cohortId: string): Promise<{ outcomes: TrackOutcome[]; taskIds: string[] }> {
    // Two runs for one cohort must not both decide a track has nothing and generate twice.
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`provision:${cohortId}`}))`;

    const cohort = await this.db.cohort.findUnique({
      where: { id: cohortId },
      include: {
        tracks: {
          orderBy: { assignedAt: 'asc' },
          select: { track: { select: { id: true, name: true, syllabus: true } } },
        },
      },
    });
    const wanted =
      cohort?.status === CohortStatus.ACTIVE ||
      (cohort?.status === CohortStatus.UPCOMING && cohort.acceptingApplications);
    if (!cohort || !wanted) return { outcomes: [], taskIds: [] };

    const now = this.clock.now();
    // The cohort's own closing time is final: a new test is not written in its place.
    if (cohort.entryTestEndAt && cohort.entryTestEndAt <= now) return { outcomes: [], taskIds: [] };
    const trackIds = cohort.tracks.map(({ track }) => track.id);
    const existing = await this.db.assessmentDistribution.findMany({
      where: {
        cohortId,
        status: { not: AssessmentDistributionStatus.CLOSED },
        assessment: { variant: APPLICATION_VARIANT, status: AssessmentStatus.READY },
        OR: [{ trackId: { in: trackIds } }, { trackId: null }],
      },
      select: { trackId: true, status: true, availableUntil: true },
    });
    const candidates = await this.db.assessment.findMany({
      where: { cohortId, trackId: { in: trackIds }, variant: APPLICATION_VARIANT },
      select: {
        id: true,
        trackId: true,
        status: true,
        estimatedDuration: true,
        createdAt: true,
        _count: { select: { distributions: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const outcomes: TrackOutcome[] = [];
    const taskIds: string[] = [];
    for (const { track } of cohort.tracks) {
      // A distribution with no track covers every track of the cohort.
      const covering = existing.filter((d) => d.trackId === track.id || d.trackId === null);
      const open = covering.some(
        (d) =>
          d.status === AssessmentDistributionStatus.ACTIVE &&
          (!d.availableUntil || d.availableUntil > now),
      );
      if (open) {
        outcomes.push({ track: track.name, action: 'open' });
        continue;
      }
      if (covering.some((d) => d.status === AssessmentDistributionStatus.DRAFT)) {
        // Someone is preparing one by hand; publishing it is their call.
        outcomes.push({ track: track.name, action: 'left', detail: 'a draft exists' });
        continue;
      }

      const mine = candidates.filter((a) => a.trackId === track.id);
      const ready = mine.find(
        (a) => a.status === AssessmentStatus.READY && a._count.distributions === 0,
      );
      if (ready) {
        const window = availabilityWindow(cohort, now);
        const distribution = await this.distributions.create({
          assessment_id: ready.id,
          cohort_id: cohort.id,
          track_id: track.id,
          title: `${track.name} Application Assessment - ${cohort.name}`.slice(0, 255),
          description: `Application assessment for ${track.name} applicants in ${cohort.name}.`,
          available_from: window.from.toISOString(),
          available_until: window.until.toISOString(),
          target_type: AssessmentTargetType.GROUP,
          is_proctored: this.settings.proctored,
          max_attempts: this.settings.maxAttempts,
          passing_score: this.settings.passingScore,
          // A cohort can ask for a longer test than the usual time allows for.
          time_limit_minutes: Math.max(this.settings.timeLimitMinutes, ready.estimatedDuration),
        });
        await this.distributions.publish(distribution.distribution_id);
        outcomes.push({
          track: track.name,
          action: 'opened',
          detail: distribution.distribution_id,
        });
        continue;
      }
      if (mine.some((a) => a.status === AssessmentStatus.GENERATING)) {
        outcomes.push({ track: track.name, action: 'waiting' });
        continue;
      }
      const recentFailures = mine.filter(
        (a) =>
          a.status === AssessmentStatus.FAILED && now.getTime() - a.createdAt.getTime() < DAY_MS,
      ).length;
      if (recentFailures >= MAX_FAILURES_PER_DAY) {
        outcomes.push({
          track: track.name,
          action: 'gave-up',
          detail: `${recentFailures} generations failed in the last day`,
        });
        continue;
      }

      const { taskId } = await this.assessments.createGeneration(
        {
          cohort_id: cohort.id,
          track_id: track.id,
          course_type: track.name.slice(0, 120),
          difficulty: this.settings.difficulty,
          question_type: this.settings.questionType,
          knowledge_questions: cohort.entryKnowledgeQuestions,
          aptitude_questions: cohort.entryAptitudeQuestions,
          candidate_level: this.settings.candidateLevel,
          focus_areas: focusAreas(track.syllabus, track.name),
          variant: APPLICATION_VARIANT,
        },
        null,
      );
      taskIds.push(taskId);
      outcomes.push({ track: track.name, action: 'generating' });
    }
    return { outcomes, taskIds };
  }
}

/**
 * When the entry test is open: the cohort's own entry test dates. A cohort saved before those
 * existed uses its application window, else its run dates, else a rolling window from now.
 */
export function availabilityWindow(
  cohort: {
    entryTestStartAt: Date | null;
    entryTestEndAt: Date | null;
    applicationStartAt: Date | null;
    applicationEndAt: Date | null;
    startDate: Date;
    endDate: Date;
  },
  now: Date,
): Window {
  if (cohort.entryTestStartAt && cohort.entryTestEndAt) {
    return { from: cohort.entryTestStartAt, until: cohort.entryTestEndAt };
  }
  const candidates: [Date | null, Date | null][] = [
    [
      cohort.applicationStartAt,
      cohort.applicationEndAt && applicationsCloseAt(cohort.applicationEndAt),
    ],
    [cohort.startDate, cohort.endDate],
  ];
  for (const [from, until] of candidates) {
    if (from && until && until > now && until > from) return { from, until };
  }
  return { from: now, until: new Date(now.getTime() + FALLBACK_WINDOW_DAYS * DAY_MS) };
}

/** The syllabus titles as topics for the questions, or the track's name when it has none. */
export function focusAreas(syllabus: unknown, fallback: string): string[] {
  const titles = Array.isArray(syllabus)
    ? syllabus
        .map((item: unknown) =>
          typeof item === 'object' && item !== null && 'title' in item
            ? String(item.title).trim()
            : '',
        )
        .filter(Boolean)
    : [];
  const unique = [...new Set(titles)].slice(0, MAX_FOCUS_AREAS);
  return unique.length ? unique : [fallback];
}
