import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { portalLinks } from '../../common/utils/portal-links';
import type { AppConfig, AssessmentConfig, EmailConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentTargetType,
  StudentStatus,
  UserStatus,
} from '../../generated/prisma/enums';
import { formatDuration } from '../applications/application-mailer.service';
import { APPLICATION_VARIANT } from '../assessments/distributions.service';
import { EmailOutbox, OutboxMessage } from '../email/email-outbox.service';
import { NoticeKind, NotificationPolicy } from './notification-policy.service';

const PAGE = 200;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/**
 * How far back the worker looks for something to tell a student about. It bounds the work of
 * each pass, and means switching the emails on never mails about last term's assessments.
 */
const LOOKBACK_MS = DAY_MS;

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

const mailed = {
  user: { select: { status: true, profile: { select: { firstName: true } } } },
  distribution: { include: { assessment: { select: { estimatedDuration: true } } } },
} satisfies Prisma.AssessmentAssignmentInclude;
type Row = Prisma.AssessmentAssignmentGetPayload<{ include: typeof mailed }>;

/** A student's place in an assessment their cohort (or they by name) was given. Never an applicant's. */
const STUDENTS = {
  userId: { not: null },
  applicationId: null,
  user: { status: UserStatus.ACTIVE },
  // Someone who withdrew is told only about an assessment they were given by name.
  OR: [
    { distribution: { targetType: AssessmentTargetType.INDIVIDUAL } },
    { NOT: { user: { student: { is: { status: StudentStatus.WITHDRAWN } } } } },
  ],
} satisfies Prisma.AssessmentAssignmentWhereInput;
const COURSEWORK = {
  assessment: { variant: { not: APPLICATION_VARIANT } },
} satisfies Prisma.AssessmentDistributionWhereInput;

export interface StudentNoticeCounts {
  assigned: number;
  reminder: number;
  expired: number;
  graded: number;
  failed: number;
}

interface Notice {
  kind: NoticeKind;
  key: string;
  row: Row;
  message: () => Omit<OutboxMessage, 'to' | 'userId'>;
}

/**
 * The four emails a student gets about an assessment: it is open, it closes soon, it closed
 * without an attempt from them, and their score. The worker calls `sweep`; nothing in a
 * request sends these. Each is keyed in the outbox (`enqueueOnce`), so a second worker or a
 * second pass writes nothing, and each asks `NotificationPolicy` first.
 *
 * Applicants' entry tests are not handled here: `AssessmentNoticesService` owns those.
 */
@Injectable()
export class StudentAssessmentNotices extends PrismaRepository {
  private readonly logger = new Logger(StudentAssessmentNotices.name);
  private readonly enabled: boolean;
  private readonly reminderMs: number;
  private readonly assessmentsUrl: string;
  private readonly timeZone: string;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly outbox: EmailOutbox,
    private readonly policy: NotificationPolicy,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    const { notices } = config.getOrThrow<AssessmentConfig>('assessment');
    this.enabled = notices.enabled;
    this.reminderMs = notices.reminderDays * DAY_MS;
    this.assessmentsUrl = portalLinks(
      config.getOrThrow<AppConfig>('app').webBaseUrl,
    ).studentAssessments();
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  async sweep(): Promise<StudentNoticeCounts> {
    const counts: StudentNoticeCounts = {
      assigned: 0,
      reminder: 0,
      expired: 0,
      graded: 0,
      failed: 0,
    };
    if (!this.enabled) return counts;
    const now = this.clock.now();
    counts.assigned = await this.pass(counts, this.assigned(now));
    counts.reminder = await this.pass(counts, this.reminders(now));
    counts.expired = await this.pass(counts, this.expired(now));
    counts.graded = await this.graded(counts, now);
    if (counts.assigned + counts.reminder + counts.expired + counts.graded + counts.failed > 0) {
      this.logger.log({ ...counts }, 'Student assessment notices queued');
    }
    return counts;
  }

  // ── What is due ────────────────────────────────────────────────────────────

  /**
   * Published in the last day and still open. Only people assigned by the publication itself:
   * a student who joins the cohort later is assigned when they open their assessments page,
   * and is looking at it already.
   */
  private assigned(now: Date) {
    return {
      where: {
        ...STUDENTS,
        status: AssessmentAssignmentStatus.ASSIGNED,
        distribution: {
          ...COURSEWORK,
          status: AssessmentDistributionStatus.ACTIVE,
          publishedAt: { gt: new Date(now.getTime() - LOOKBACK_MS) },
          OR: [{ availableUntil: null }, { availableUntil: { gt: now } }],
        },
      } satisfies Prisma.AssessmentAssignmentWhereInput,
      notice: (row: Row): Notice | null => {
        const { distribution } = row;
        if (!distribution.publishedAt || row.assignedAt > distribution.publishedAt) return null;
        const opensLater = distribution.availableFrom !== null && distribution.availableFrom > now;
        const until = distribution.availableUntil;
        return {
          kind: 'assessment.assigned',
          key: `assessment-assigned:${row.id}`,
          row,
          message: () => ({
            template: 'student-assessment-assigned',
            subject: `New assessment: ${distribution.title}`,
            data: {
              AssessmentTitle: distribution.title,
              WindowSummary: opensLater
                ? `It opens on ${this.dateTime(distribution.availableFrom!)}.`
                : until
                  ? `It is open now and closes on ${this.dateTime(until)}.`
                  : 'It is open now.',
              OpensAt: opensLater ? this.dateTime(distribution.availableFrom!) : 'Open now',
              ClosesAt: until ? this.dateTime(until) : 'No closing date',
              TimeAllowed: this.timeAllowed(row),
              AttemptsAllowed: plural(distribution.maxAttempts, 'attempt'),
              PassingScore: `${distribution.passingScore}%`,
              AssessmentUrl: this.assessmentsUrl,
            },
          }),
        };
      },
    };
  }

  /**
   * Open, closing within the reminder period, and not completed. An assessment whose whole
   * window is shorter than the reminder period gets none: the "open" email already named the
   * closing time. A moved closing time is a new deadline, so it reminds again.
   */
  private reminders(now: Date) {
    return {
      where: {
        ...STUDENTS,
        status: {
          in: [
            AssessmentAssignmentStatus.ASSIGNED,
            AssessmentAssignmentStatus.STARTED,
            AssessmentAssignmentStatus.IN_PROGRESS,
          ],
        },
        distribution: {
          ...COURSEWORK,
          status: AssessmentDistributionStatus.ACTIVE,
          availableUntil: { gt: now, lte: new Date(now.getTime() + this.reminderMs) },
          OR: [{ availableFrom: null }, { availableFrom: { lte: now } }],
        },
      } satisfies Prisma.AssessmentAssignmentWhereInput,
      notice: (row: Row): Notice | null => {
        const { distribution } = row;
        const until = distribution.availableUntil!;
        const remindFrom = until.getTime() - this.reminderMs;
        const told = Math.max(row.assignedAt.getTime(), distribution.publishedAt?.getTime() ?? 0);
        if (told > remindFrom) return null;
        return {
          kind: 'assessment.reminder',
          key: `assessment-reminder:${row.id}:${until.toISOString()}`,
          row,
          message: () => ({
            template: 'student-assessment-reminder',
            subject: `Reminder: ${distribution.title} closes soon`,
            data: {
              AssessmentTitle: distribution.title,
              ClosesAt: this.dateTime(until),
              TimeRemaining: remaining(until.getTime() - now.getTime()),
              TimeAllowed: this.timeAllowed(row),
              AssessmentUrl: this.assessmentsUrl,
            },
          }),
        };
      },
    };
  }

  /** Closed in the last day, by its date or by hand, and never started by this student. */
  private expired(now: Date) {
    const since = new Date(now.getTime() - LOOKBACK_MS);
    return {
      where: {
        ...STUDENTS,
        attemptsUsed: 0,
        status: { in: [AssessmentAssignmentStatus.ASSIGNED, AssessmentAssignmentStatus.EXPIRED] },
        distribution: {
          ...COURSEWORK,
          publishedAt: { not: null },
          OR: [
            { status: AssessmentDistributionStatus.CLOSED, closedAt: { gt: since } },
            {
              status: { not: AssessmentDistributionStatus.DRAFT },
              availableUntil: { gt: since, lte: now },
            },
          ],
        },
      } satisfies Prisma.AssessmentAssignmentWhereInput,
      notice: (row: Row): Notice | null => {
        const { distribution } = row;
        // Whichever came first is when it stopped being possible to take.
        const closedAt = [distribution.availableUntil, distribution.closedAt]
          .filter((at): at is Date => at !== null && at <= now)
          .sort((a, b) => a.getTime() - b.getTime())[0];
        if (!closedAt || closedAt <= since) return null;
        return {
          kind: 'assessment.expired',
          key: `assessment-expired:${row.id}`,
          row,
          message: () => ({
            template: 'student-assessment-expired',
            subject: `Assessment closed: ${distribution.title}`,
            data: { AssessmentTitle: distribution.title, ClosedAt: this.dateTime(closedAt) },
          }),
        };
      },
    };
  }

  /** Attempts marked in the last day: one email per marked attempt, with the real tally. */
  private async graded(counts: StudentNoticeCounts, now: Date): Promise<number> {
    let sent = 0;
    let after = 0;
    for (;;) {
      const scores = await this.db.assessmentScore.findMany({
        where: {
          id: { gt: after },
          scoredAt: { gt: new Date(now.getTime() - LOOKBACK_MS) },
          session: { assignment: { ...STUDENTS, distribution: COURSEWORK } },
        },
        include: { session: { include: { assignment: { include: mailed } } } },
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      const notices = scores.flatMap((score): Notice[] => {
        const row = score.session?.assignment;
        if (!row) return [];
        const { distribution } = row;
        const left = distribution.maxAttempts - row.attemptsUsed;
        const open =
          distribution.status === AssessmentDistributionStatus.ACTIVE &&
          (!distribution.availableUntil || distribution.availableUntil > now);
        return [
          {
            kind: 'assessment.graded',
            key: `assessment-graded:${score.sessionId}`,
            row,
            message: () => ({
              template: 'student-assessment-graded',
              subject: `Your result: ${distribution.title}`,
              data: {
                AssessmentTitle: distribution.title,
                AssessmentScore: `${score.correctAnswers} / ${score.totalQuestions}`,
                AssessmentPercentage: `${Math.round(score.scorePercentage)}%`,
                AssessmentGrade: `${score.passed ? 'Pass' : 'Not passed'} (${score.passingScore}% required)`,
                AttemptsNote:
                  left > 0 && open
                    ? `You have ${plural(left, 'attempt')} left${
                        distribution.availableUntil
                          ? `, and the assessment stays open until ${this.dateTime(distribution.availableUntil)}`
                          : ''
                      }.`
                    : 'You have no attempts left on this assessment.',
                ResultsUrl: this.assessmentsUrl,
              },
            }),
          },
        ];
      });
      sent += await this.queue(counts, notices);
      if (scores.length < PAGE) return sent;
      after = scores[scores.length - 1].id;
    }
  }

  // ── Sending ────────────────────────────────────────────────────────────────

  /** Walks every matching assignment in id order. */
  private async pass(
    counts: StudentNoticeCounts,
    due: {
      where: Prisma.AssessmentAssignmentWhereInput;
      notice: (row: Row) => Notice | null;
    },
  ): Promise<number> {
    let sent = 0;
    let after: string | undefined;
    for (;;) {
      const page: Row[] = await this.db.assessmentAssignment.findMany({
        where: { ...due.where, ...(after ? { id: { gt: after } } : {}) },
        include: mailed,
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      const notices = page.flatMap((row) => due.notice(row) ?? []);
      sent += await this.queue(counts, notices);
      if (page.length < PAGE) return sent;
      after = page[page.length - 1].id;
    }
  }

  /** Drops what was already written and what the person has switched off, then writes the rest. */
  private async queue(counts: StudentNoticeCounts, notices: Notice[]): Promise<number> {
    if (!notices.length) return 0;
    const written = await this.outbox.alreadyWritten(notices.map((notice) => notice.key));
    const fresh = notices.filter((notice) => !written.has(notice.key));
    if (!fresh.length) return 0;
    const allowed = new Set(
      (
        await this.policy.recipients(
          fresh[0].kind,
          fresh.map((notice) => ({ userId: notice.row.userId, key: notice.key })),
        )
      ).map((person) => person.key),
    );
    const ids: string[] = [];
    for (const notice of fresh) {
      if (!allowed.has(notice.key)) continue;
      try {
        const message = notice.message();
        const id = await this.outbox.enqueueOnce(notice.key, {
          ...message,
          to: notice.row.email,
          userId: notice.row.userId,
          data: {
            Name: notice.row.user?.profile?.firstName?.trim() || 'there',
            Email: notice.row.email,
            ...message.data,
          },
        });
        if (id) ids.push(id);
      } catch (err) {
        counts.failed += 1;
        this.logger.error({ err, assignmentId: notice.row.id }, 'Student assessment notice failed');
      }
    }
    await this.outbox.dispatch(ids);
    return ids.length;
  }

  private timeAllowed(row: Row): string {
    return formatDuration(
      row.distribution.timeLimitMinutes ?? row.distribution.assessment.estimatedDuration,
    );
  }

  private dateTime(value: Date): string {
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
      timeZone: this.timeZone,
    }).format(value);
  }
}

/** "2 days", "5 hours", "less than an hour". */
function remaining(ms: number): string {
  if (ms >= DAY_MS) return plural(Math.floor(ms / DAY_MS), 'day');
  if (ms >= HOUR_MS) return plural(Math.floor(ms / HOUR_MS), 'hour');
  return 'less than an hour';
}
