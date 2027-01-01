import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import type { AssessmentConfig } from '../../config';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  ApplicationNoticeKind,
  ApplicationStatus,
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentTargetType,
  CohortStatus,
} from '../../generated/prisma/enums';
import { APPLICATION_VARIANT, DistributionsService } from '../assessments/distributions.service';
import { ApplicationMailer } from './application-mailer.service';

const PAGE = 200;
const DAY_MS = 86_400_000;

const mailed = {
  cohort: { select: { name: true, startDate: true, endDate: true } },
  track: { select: { name: true } },
  notices: { select: { kind: true } },
} satisfies Prisma.ApplicationInclude;
type Row = Prisma.ApplicationGetPayload<{ include: typeof mailed }>;

/** Where the entry test for one cohort and track stands right now. */
type TestWindow =
  | { state: 'open'; started: boolean; closesAt: Date | null }
  | { state: 'closed'; closedAt: Date | null }
  | { state: 'none' };

export interface NoticeCounts {
  reminder: number;
  expired: number;
  graded: number;
  failed: number;
}

/**
 * The three emails about an entry test that nothing in a request triggers: a reminder before
 * the test closes, a notice when it closed unsat, and the result once an attempt is marked.
 * The worker calls `sweep`; each application gets each email once.
 */
@Injectable()
export class AssessmentNoticesService extends PrismaRepository {
  private readonly logger = new Logger(AssessmentNoticesService.name);
  private readonly enabled: boolean;
  private readonly reminderMs: number;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly distributions: DistributionsService,
    private readonly mailer: ApplicationMailer,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    const { notices } = config.getOrThrow<AssessmentConfig>('assessment');
    this.enabled = notices.enabled;
    this.reminderMs = notices.reminderDays * DAY_MS;
  }

  async sweep(): Promise<NoticeCounts> {
    const counts: NoticeCounts = { reminder: 0, expired: 0, graded: 0, failed: 0 };
    if (!this.enabled) return counts;
    await this.results(counts);
    await this.deadlines(counts);
    if (counts.reminder + counts.expired + counts.graded + counts.failed > 0) {
      this.logger.log({ ...counts }, 'Assessment notices queued');
    }
    return counts;
  }

  /** Applicants whose attempt has been marked and who have not been told. */
  private async results(counts: NoticeCounts): Promise<void> {
    await this.each(
      {
        status: {
          in: [ApplicationStatus.ASSESSMENT_SCHEDULED, ApplicationStatus.ASSESSMENT_SUBMITTED],
        },
        cohort: { status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] } },
        assessmentAssignments: { some: { status: AssessmentAssignmentStatus.COMPLETED } },
        notices: { none: { kind: ApplicationNoticeKind.ASSESSMENT_GRADED } },
      },
      counts,
      async (application) => {
        const assignments = await this.db.assessmentAssignment.findMany({
          where: { applicationId: application.id },
          select: { id: true },
        });
        // Their best attempt is the one that counts.
        const score = await this.db.assessmentScore.findFirst({
          where: { assignmentId: { in: assignments.map((row) => row.id) } },
          orderBy: [{ scorePercentage: 'desc' }, { scoredAt: 'desc' }],
        });
        if (!score) return;
        const sent = await this.send(application.id, ApplicationNoticeKind.ASSESSMENT_GRADED, () =>
          this.mailer.queueAssessmentGraded(application, score),
        );
        if (sent) counts.graded += 1;
      },
    );
  }

  /** Applicants still to sit the test: chase them near the deadline, tell them once it passed. */
  private async deadlines(counts: NoticeCounts): Promise<void> {
    const windows = new Map<string, TestWindow>();
    const now = this.clock.now();
    await this.each(
      {
        status: ApplicationStatus.ASSESSMENT_SCHEDULED,
        cohortId: { not: null },
        cohort: { status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] } },
        assessmentAssignments: { none: { status: AssessmentAssignmentStatus.COMPLETED } },
        notices: { none: { kind: ApplicationNoticeKind.ASSESSMENT_EXPIRED } },
      },
      counts,
      async (application) => {
        const cohortId = application.cohortId!;
        const key = `${cohortId}:${application.trackId ?? ''}`;
        const window = windows.get(key) ?? (await this.window(cohortId, application.trackId));
        windows.set(key, window);

        if (window.state === 'closed') {
          const sent = await this.send(
            application.id,
            ApplicationNoticeKind.ASSESSMENT_EXPIRED,
            () => this.mailer.queueAssessmentExpired(application, window.closedAt),
          );
          if (sent) counts.expired += 1;
          return;
        }
        if (window.state !== 'open' || !window.started || !window.closesAt) return;
        const { closesAt } = window;
        const reminded = application.notices.some(
          (notice) => notice.kind === ApplicationNoticeKind.ASSESSMENT_REMINDER,
        );
        if (reminded || closesAt.getTime() - now.getTime() > this.reminderMs) return;
        const sent = await this.send(
          application.id,
          ApplicationNoticeKind.ASSESSMENT_REMINDER,
          () => this.mailer.queueAssessmentReminder(application, closesAt),
        );
        if (sent) counts.reminder += 1;
      },
    );
  }

  /**
   * An open test wins. Failing that, a test that has closed means the window is over; no test
   * at all means there was never anything to miss, so nobody is told anything.
   */
  private async window(cohortId: string, trackId: string | null): Promise<TestWindow> {
    const now = this.clock.now();
    const open = await this.distributions.entryTestFor(cohortId, trackId);
    if (open) {
      return {
        state: 'open',
        started: !open.availableFrom || open.availableFrom <= now,
        closesAt: open.availableUntil,
      };
    }
    const closed = await this.db.assessmentDistribution.findFirst({
      where: {
        cohortId,
        targetType: AssessmentTargetType.GROUP,
        assessment: { variant: APPLICATION_VARIANT },
        AND: [
          { OR: [{ trackId: null }, ...(trackId ? [{ trackId }] : [])] },
          {
            OR: [
              { status: AssessmentDistributionStatus.CLOSED },
              { status: AssessmentDistributionStatus.ACTIVE, availableUntil: { lte: now } },
            ],
          },
        ],
      },
      orderBy: [{ availableUntil: 'desc' }, { id: 'desc' }],
      select: { availableUntil: true },
    });
    if (!closed) return { state: 'none' };
    // Closed by hand before its date: the email names no date rather than a wrong one.
    const passed = closed.availableUntil !== null && closed.availableUntil <= now;
    return { state: 'closed', closedAt: passed ? closed.availableUntil : null };
  }

  /** Walks every matching application in id order; one failure never stops the rest. */
  private async each(
    where: Prisma.ApplicationWhereInput,
    counts: NoticeCounts,
    handle: (application: Row) => Promise<void>,
  ): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const page: Row[] = await this.db.application.findMany({
        where: { ...where, ...(after ? { id: { gt: after } } : {}) },
        include: mailed,
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      for (const application of page) {
        try {
          await handle(application);
        } catch (err) {
          counts.failed += 1;
          this.logger.error({ err, applicationId: application.id }, 'Assessment notice failed');
        }
      }
      if (page.length < PAGE) return;
      after = page[page.length - 1].id;
    }
  }

  private async send(
    applicationId: string,
    kind: ApplicationNoticeKind,
    queue: () => Promise<string>,
  ): Promise<boolean> {
    const emailId = await this.record(applicationId, kind, queue);
    if (!emailId) return false;
    await this.mailer.dispatch([emailId]);
    return true;
  }

  /**
   * The notice row and the email are written together. The unique key on the row is what
   * makes a second worker, or a second sweep, skip instead of sending again.
   */
  @Transactional()
  private async record(
    applicationId: string,
    kind: ApplicationNoticeKind,
    queue: () => Promise<string>,
  ): Promise<string | null> {
    const made = await this.db.applicationNotice.createMany({
      data: [{ id: newId(), applicationId, kind, sentAt: this.clock.now() }],
      skipDuplicates: true,
    });
    return made.count ? queue() : null;
  }
}
