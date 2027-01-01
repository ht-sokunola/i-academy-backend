import { sessionScope } from './access';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import { STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  ApplicationStatus,
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentSessionStatus,
  AssessmentStatus,
  AssessmentTargetType,
  AssessmentTaskKind,
  AssessmentTaskStatus,
} from '../../generated/prisma/enums';
import { listOf, type MyAssignmentsQueryDto, type StartSessionDto } from './assessments.dto';
import { APPLICATION_VARIANT, DistributionsService } from './distributions.service';
import { isAssessmentEligible, NOT_ASSESSMENT_ELIGIBLE } from './eligibility';
import {
  type AnswerMap,
  isGiven,
  integrityScore,
  isViolation,
  mark,
  type MarkableQuestion,
  seededShuffle,
} from './scoring';

/** A submission this long after the deadline is still taken: the timer and the network are not exact. */
export const SUBMIT_GRACE_MS = 60_000;
const MAX_EVENTS_PER_SESSION = 2000;
const MAX_EVENT_DATA_CHARS = 4000;
const MAX_ANSWER_CHARS = 2000;
/** More options than any question has. */
const MAX_CHOICES = 20;
const SWEEP_BATCH = 200;

const OPEN: AssessmentSessionStatus[] = [
  AssessmentSessionStatus.STARTED,
  AssessmentSessionStatus.IN_PROGRESS,
];

/** An assignment that can still be taken, reminded about or reported as closed unattempted. */
const OPEN_ASSIGNMENT: AssessmentAssignmentStatus[] = [
  AssessmentAssignmentStatus.ASSIGNED,
  AssessmentAssignmentStatus.STARTED,
  AssessmentAssignmentStatus.IN_PROGRESS,
];

/** How an attempt that ran out of time ended: its saved answers were marked, or it had none. */
type Ended = 'marked' | 'expired' | 'unchanged';

/** Who is taking the assessment: a signed-in user, or an applicant proved by id and email. */
interface Taker {
  userId: string | null;
  applicationId: string | null;
  email: string;
  name: string;
  /** The cohort and track whose assessments are theirs. Null for a student who is not enrolled. */
  cohortId: string | null;
  trackId: string | null;
  /** True for someone with a student record who is not enrolled (onboarding, graduated, withdrawn). */
  notEnrolled: boolean;
}

type SessionRow = Prisma.AssessmentSessionGetPayload<object>;
type DistributionRow = Prisma.AssessmentDistributionGetPayload<object>;

const sessionNotFound = () => DomainError.notFound('Assessment session not found');
const sessionOver = (message = 'This attempt has ended and can no longer be changed.') =>
  new DomainError(ErrorCode.SESSION_EXPIRED, message, HttpStatus.GONE);
const unavailable = (message: string) =>
  DomainError.conflict(ErrorCode.ASSESSMENT_UNAVAILABLE, message);

const myAssignmentInclude = {
  distribution: {
    include: { assessment: { include: { _count: { select: { questions: true } } } } },
  },
} satisfies Prisma.AssessmentAssignmentInclude;

/** The row a person sees for an assessment assigned to them. */
const presentMyAssignment = ({
  distribution,
  ...row
}: Prisma.AssessmentAssignmentGetPayload<{ include: typeof myAssignmentInclude }>) => ({
  assignment_id: row.id,
  distribution_id: distribution.id,
  distribution_title: distribution.title,
  distribution_description: distribution.description,
  distribution_status: distribution.status,
  assessment_id: row.assessmentId,
  course_type: distribution.assessment.courseType,
  difficulty: distribution.assessment.difficulty,
  total_questions: distribution.assessment._count.questions,
  estimated_duration: distribution.assessment.estimatedDuration,
  status: row.status,
  attempts_used: row.attemptsUsed,
  max_attempts: distribution.maxAttempts,
  best_score: row.bestScore,
  latest_score: row.latestScore,
  passed: row.passed,
  time_limit_minutes: distribution.timeLimitMinutes ?? distribution.assessment.estimatedDuration,
  is_proctored: distribution.isProctored,
  passing_score: distribution.passingScore,
  available_from: distribution.availableFrom?.toISOString() ?? null,
  available_until: distribution.availableUntil?.toISOString() ?? null,
  assigned_at: row.assignedAt.toISOString(),
});

@Injectable()
export class SessionsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly distributions: DistributionsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Starting ───────────────────────────────────────────────────────────────

  async start(input: StartSessionDto, user: AuthenticatedUser | null) {
    if (!input.assignment_id && !input.distribution_id) {
      throw DomainError.validation('distribution_id', 'Say which assessment you are starting.');
    }
    const taker = await this.resolveTaker(input, user);
    return this.begin(input, taker);
  }

  private async resolveTaker(
    input: StartSessionDto,
    user: AuthenticatedUser | null,
  ): Promise<Taker> {
    if (user) {
      const row = await this.db.user.findUnique({
        where: { id: user.id },
        select: {
          profile: { select: { firstName: true, lastName: true } },
          student: { select: { cohortId: true, trackId: true, status: true } },
        },
      });
      // Only an enrolled student belongs to their cohort's assessments (see eligibility.ts).
      const enrolled = row?.student ? isAssessmentEligible(row.student.status) : false;
      return {
        userId: user.id,
        applicationId: null,
        email: user.email.toLowerCase(),
        name:
          [row?.profile?.firstName, row?.profile?.lastName].filter(Boolean).join(' ') || user.email,
        cohortId: enrolled ? (row?.student?.cohortId ?? null) : null,
        trackId: enrolled ? (row?.student?.trackId ?? null) : null,
        notEnrolled: row?.student ? !enrolled : false,
      };
    }

    if (!input.application_id || !input.applicant_email) {
      throw DomainError.unauthenticated(
        'Sign in, or send your application id and email, to start this assessment.',
      );
    }
    const application = await this.db.application.findUnique({
      where: { id: input.application_id },
    });
    // One answer for "no such application" and "wrong email", so ids cannot be probed.
    if (!application || application.applicantEmail.toLowerCase() !== input.applicant_email) {
      throw DomainError.notFound('Application not found');
    }
    if (
      application.status !== ApplicationStatus.ASSESSMENT_SCHEDULED &&
      application.status !== ApplicationStatus.ASSESSMENT_SUBMITTED
    ) {
      throw unavailable('Your application is not at the assessment stage.');
    }
    return {
      userId: null,
      applicationId: application.id,
      email: application.applicantEmail.toLowerCase(),
      name: `${application.firstName} ${application.lastName}`.trim(),
      cohortId: application.cohortId,
      trackId: application.trackId,
      notEnrolled: false,
    };
  }

  @Transactional()
  private async begin(input: StartSessionDto, taker: Taker) {
    const now = this.clock.now();
    const { assignmentId, distribution } = input.assignment_id
      ? await this.ownAssignment(input.assignment_id, taker)
      : await this.assignmentFor(input.distribution_id!, taker, now);

    if (distribution.status === AssessmentDistributionStatus.CLOSED) {
      throw unavailable('This assessment has closed.');
    }
    if (distribution.status !== AssessmentDistributionStatus.ACTIVE) {
      throw DomainError.notFound('Assessment not found');
    }
    if (distribution.availableFrom && now < distribution.availableFrom) {
      throw unavailable('This assessment is not open yet.');
    }
    if (distribution.availableUntil && now > distribution.availableUntil) {
      throw unavailable('This assessment has closed.');
    }

    const assessment = await this.db.assessment.findUnique({
      where: { id: distribution.assessmentId },
      include: { questions: { orderBy: { position: 'asc' } } },
    });
    if (
      !assessment ||
      assessment.status !== AssessmentStatus.READY ||
      !assessment.questions.length
    ) {
      throw DomainError.unprocessable(
        ErrorCode.ASSESSMENT_NOT_READY,
        'This assessment has no questions yet. Please check back later.',
      );
    }
    if (
      taker.notEnrolled &&
      distribution.targetType === AssessmentTargetType.GROUP &&
      assessment.variant !== APPLICATION_VARIANT
    ) {
      // Their place may still be listed (an attempt they made before leaving is kept).
      throw DomainError.forbidden('This assessment is for students enrolled in its cohort.');
    }

    // Two tabs starting at once must end up in the same attempt, not use two.
    await this.db
      .$queryRaw`SELECT id FROM assessment_assignments WHERE id = ${assignmentId}::uuid FOR UPDATE`;
    const assignment = await this.db.assessmentAssignment.findUniqueOrThrow({
      where: { id: assignmentId },
    });

    const open = await this.db.assessmentSession.findFirst({
      where: { assignmentId, status: { in: OPEN } },
      orderBy: { startedAt: 'desc' },
    });
    if (open) {
      if (!this.isOver(open, now)) return presentStarted(open, assessment.questions, distribution);
      await this.expire(open.id);
    }

    if (assignment.attemptsUsed >= distribution.maxAttempts) {
      throw DomainError.conflict(
        ErrorCode.ATTEMPTS_EXHAUSTED,
        distribution.maxAttempts === 1
          ? 'You have already taken this assessment.'
          : 'You have used all your attempts for this assessment.',
      );
    }

    const timeLimitMinutes = distribution.timeLimitMinutes ?? assessment.estimatedDuration;
    const timerEnds = new Date(now.getTime() + timeLimitMinutes * 60_000);
    // Unguessable: for an applicant with no account, holding this id is what proves the attempt is theirs.
    const id = randomUUID();
    const session = await this.db.assessmentSession.create({
      data: {
        id,
        assignmentId,
        assessmentId: assessment.id,
        distributionId: distribution.id,
        userId: taker.userId,
        questionOrder: questionOrder(
          assessment.questions,
          distribution.shuffleQuestions ? id : null,
        ),
        timeLimitMinutes,
        startedAt: now,
        // The window's end is a deadline too: starting late does not extend it.
        expiresAt:
          distribution.availableUntil && distribution.availableUntil < timerEnds
            ? distribution.availableUntil
            : timerEnds,
      },
    });
    await this.db.assessmentAssignment.update({
      where: { id: assignmentId },
      data: {
        attemptsUsed: { increment: 1 },
        status: AssessmentAssignmentStatus.STARTED,
        startedAt: assignment.startedAt ?? now,
        userId: assignment.userId ?? taker.userId,
        applicationId: assignment.applicationId ?? taker.applicationId,
      },
    });
    return presentStarted(session, assessment.questions, distribution);
  }

  private async ownAssignment(id: string, taker: Taker) {
    const assignment = await this.db.assessmentAssignment.findUnique({
      where: { id },
      include: { distribution: true },
    });
    const theirs =
      assignment &&
      (taker.userId
        ? assignment.userId === taker.userId || assignment.email === taker.email
        : assignment.applicationId === taker.applicationId);
    if (!assignment || !theirs) throw DomainError.notFound('Assignment not found');
    return { assignmentId: assignment.id, distribution: assignment.distribution };
  }

  private async assignmentFor(distributionId: string, taker: Taker, now: Date) {
    const distribution = await this.db.assessmentDistribution.findUnique({
      where: { id: distributionId },
    });
    if (!distribution || distribution.status === AssessmentDistributionStatus.DRAFT) {
      throw DomainError.notFound('Assessment not found');
    }
    const key = { distributionId_email: { distributionId, email: taker.email } };
    const existing = await this.db.assessmentAssignment.findUnique({ where: key });
    if (existing) return { assignmentId: existing.id, distribution };

    const inCohort =
      distribution.targetType === AssessmentTargetType.GROUP &&
      distribution.cohortId !== null &&
      distribution.cohortId === taker.cohortId &&
      (distribution.trackId === null || distribution.trackId === taker.trackId);
    if (!inCohort) throw DomainError.forbidden('This assessment is not assigned to you.');

    await this.db.assessmentAssignment.createMany({
      data: [
        {
          id: newId(),
          distributionId,
          assessmentId: distribution.assessmentId,
          userId: taker.userId,
          applicationId: taker.applicationId,
          email: taker.email,
          name: taker.name,
          assignedAt: now,
        },
      ],
      skipDuplicates: true,
    });
    const created = await this.db.assessmentAssignment.findUniqueOrThrow({ where: key });
    return { assignmentId: created.id, distribution };
  }

  // ── Answering and submitting ───────────────────────────────────────────────

  async saveAnswers(
    sessionId: string,
    answers: Record<string, unknown>,
    user: AuthenticatedUser | null,
  ) {
    const session = await this.openSessionOf(sessionId, user);
    const merged = { ...(session.answers as AnswerMap), ...checkAnswers(answers, session) };
    const now = this.clock.now();
    const saved = await this.db.assessmentSession.updateMany({
      where: { id: sessionId, status: { in: OPEN } },
      data: { answers: merged, status: AssessmentSessionStatus.IN_PROGRESS, savedAt: now },
    });
    if (!saved.count) throw sessionOver();
    await this.db.assessmentAssignment.updateMany({
      where: { id: session.assignmentId, status: AssessmentAssignmentStatus.STARTED },
      data: { status: AssessmentAssignmentStatus.IN_PROGRESS },
    });
    return {
      session_id: sessionId,
      status: AssessmentSessionStatus.IN_PROGRESS,
      saved_at: now.toISOString(),
    };
  }

  /**
   * Marks the attempt there and then. Sending the same submission again returns the same
   * result, so a retry after a dropped connection is safe.
   */
  async submit(
    sessionId: string,
    answers: Record<string, unknown> | undefined,
    user: AuthenticatedUser | null,
    assessmentId?: string,
  ) {
    const session = await this.sessionOf(sessionId, user);
    if (assessmentId && assessmentId !== session.assessmentId) {
      throw DomainError.validation(
        'assessment_id',
        'That session belongs to a different assessment.',
      );
    }
    if (OPEN.includes(session.status) && this.isOver(session, this.clock.now())) {
      // Outside the transaction below, so the expiry is kept when the request is refused.
      // Answers saved in time are marked; the ones arriving now are too late to count.
      if ((await this.expire(sessionId)) !== 'marked') {
        throw sessionOver('Your time for this attempt ran out before it was submitted.');
      }
    }
    return this.score(sessionId, answers ?? {});
  }

  @Transactional()
  private async score(sessionId: string, answers: Record<string, unknown>) {
    await this.db
      .$queryRaw`SELECT id FROM assessment_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
    const session = await this.db.assessmentSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: { distribution: true, assignment: true },
    });

    if (session.status === AssessmentSessionStatus.COMPLETED) {
      const task = await this.scoreTask(sessionId);
      return presentSubmitted(session, task?.id ?? null, autoSubmitted(task));
    }
    if (!OPEN.includes(session.status)) throw sessionOver();

    const merged = { ...(session.answers as AnswerMap), ...checkAnswers(answers, session) };
    const taskId = await this.markAttempt(session, merged, false);
    return presentSubmitted(
      { ...session, status: AssessmentSessionStatus.COMPLETED },
      taskId,
      false,
    );
  }

  /**
   * Marks an open attempt and closes it: the score, the attempt, the person's assignment and,
   * for an applicant, their application. The caller holds the session row's lock.
   *
   * `onExpiry` is true when nobody submitted and the time ran out: the answers are the ones
   * saved in time, the attempt is dated at its deadline, and the marking is flagged
   * `auto_submitted` on its task so staff and the taker can tell it from a hand-in.
   */
  private async markAttempt(
    session: Prisma.AssessmentSessionGetPayload<{
      include: { distribution: true; assignment: true };
    }>,
    answers: AnswerMap,
    onExpiry: boolean,
  ): Promise<string> {
    const sessionId = session.id;
    const now = this.clock.now();
    const rows = await this.db.assessmentQuestion.findMany({
      where: { assessmentId: session.assessmentId, key: { in: session.questionOrder } },
    });
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const questions: MarkableQuestion[] = session.questionOrder
      .map((key) => byKey.get(key))
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
      .map((row) => ({
        key: row.key,
        type: row.type,
        options: row.options as string[],
        correctAnswer: row.correctAnswer,
        correctAnswers: row.correctAnswers,
      }));
    const marked = mark(questions, answers, session.distribution.passingScore);

    const score = await this.db.assessmentScore.create({
      data: {
        assessmentId: session.assessmentId,
        sessionId,
        assignmentId: session.assignmentId,
        email: session.assignment.email,
        totalQuestions: marked.totalQuestions,
        correctAnswers: marked.correctAnswers,
        incorrectAnswers: marked.incorrectAnswers,
        scorePercentage: marked.scorePercentage,
        passed: marked.passed,
        passingScore: session.distribution.passingScore,
        detailedResults: marked.results as unknown as Prisma.InputJsonValue,
        scoredAt: now,
      },
    });
    await this.db.assessmentSession.update({
      where: { id: sessionId },
      data: {
        status: AssessmentSessionStatus.COMPLETED,
        answers,
        // An attempt that ran out ended at its deadline, whenever that was noticed.
        completedAt: onExpiry && session.expiresAt < now ? session.expiresAt : now,
      },
    });
    await this.db.assessmentAssignment.update({
      where: { id: session.assignmentId },
      data: {
        status: AssessmentAssignmentStatus.COMPLETED,
        latestScore: marked.scorePercentage,
        bestScore: Math.max(session.assignment.bestScore ?? 0, marked.scorePercentage),
        passed: (session.assignment.passed ?? false) || marked.passed,
        completedAt: now,
      },
    });
    if (session.assignment.applicationId) {
      // The application moves on with the submission itself, not with a second request.
      await this.db.application.updateMany({
        where: {
          id: session.assignment.applicationId,
          status: ApplicationStatus.ASSESSMENT_SCHEDULED,
        },
        data: { status: ApplicationStatus.ASSESSMENT_SUBMITTED },
      });
    }
    const taskId = newId();
    await this.db.assessmentTask.create({
      data: {
        id: taskId,
        kind: AssessmentTaskKind.SCORE,
        status: AssessmentTaskStatus.COMPLETED,
        assessmentId: session.assessmentId,
        distributionId: session.distributionId,
        sessionId,
        result: {
          session_id: sessionId,
          score_id: score.id,
          score_percentage: marked.scorePercentage,
          passed: marked.passed,
          auto_submitted: onExpiry,
        },
        createdAt: now,
        startedAt: now,
        finishedAt: now,
      },
    });
    return taskId;
  }

  /** The record of an attempt's marking. Its result says whether it was marked on expiry. */
  private scoreTask(sessionId: string) {
    return this.db.assessmentTask.findFirst({
      where: { sessionId, kind: AssessmentTaskKind.SCORE },
      select: { id: true, result: true },
    });
  }

  async status(sessionId: string, user: AuthenticatedUser | null) {
    let session = await this.sessionOf(sessionId, user, true);
    if (OPEN.includes(session.status) && this.isOver(session, this.clock.now())) {
      await this.expire(sessionId);
      session = await this.db.assessmentSession.findUniqueOrThrow({ where: { id: sessionId } });
    }
    const score = await this.db.assessmentScore.findUnique({ where: { sessionId } });
    return {
      session_id: session.id,
      assignment_id: session.assignmentId,
      assessment_id: session.assessmentId,
      user_id: session.userId,
      status: session.status,
      /** True when the time ran out and the answers saved by then were marked, not handed in. */
      auto_submitted: score ? autoSubmitted(await this.scoreTask(sessionId)) : false,
      score_percentage: score?.scorePercentage ?? null,
      passed: score?.passed ?? null,
      score_id: score ? String(score.id) : null,
      started_at: session.startedAt.toISOString(),
      completed_at: session.completedAt?.toISOString() ?? null,
      expires_at: session.expiresAt.toISOString(),
    };
  }

  // ── Proctoring ─────────────────────────────────────────────────────────────

  async logEvent(
    sessionId: string,
    eventType: string,
    eventData: Record<string, unknown> | undefined,
    user: AuthenticatedUser | null,
  ) {
    const session = await this.openSessionOf(sessionId, user);
    if (eventData && JSON.stringify(eventData).length > MAX_EVENT_DATA_CHARS) {
      throw DomainError.validation('event_data', 'That event carries too much data.');
    }
    const count = await this.db.assessmentProctoringEvent.count({ where: { sessionId } });
    if (count >= MAX_EVENTS_PER_SESSION) {
      throw DomainError.tooMany(ErrorCode.RATE_LIMITED, 'Too many events for this attempt.');
    }
    const event = await this.db.assessmentProctoringEvent.create({
      data: {
        id: newId(),
        sessionId: session.id,
        eventType,
        eventData: eventData as Prisma.InputJsonValue | undefined,
        isViolation: isViolation(eventType),
        createdAt: this.clock.now(),
      },
    });
    return presentEvent(event);
  }

  async events(sessionId: string, viewer: AuthenticatedUser, eventType?: string) {
    await this.reviewed(sessionId, viewer);
    const events = await this.db.assessmentProctoringEvent.findMany({
      where: { sessionId, ...(eventType ? { eventType } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_EVENTS_PER_SESSION,
    });
    return { events: events.map(presentEvent), total: events.length };
  }

  async summary(sessionId: string, viewer: AuthenticatedUser) {
    const session = await this.reviewed(sessionId, viewer);
    const [total, byType, range] = await Promise.all([
      this.db.assessmentProctoringEvent.count({ where: { sessionId } }),
      this.db.assessmentProctoringEvent.groupBy({
        by: ['eventType'],
        where: { sessionId, isViolation: true },
        _count: { _all: true },
      }),
      this.db.assessmentProctoringEvent.aggregate({
        where: { sessionId, isViolation: true },
        _min: { createdAt: true },
        _max: { createdAt: true },
      }),
    ]);
    const violations = byType.reduce((sum, group) => sum + group._count._all, 0);
    const end = session.completedAt ?? (OPEN.includes(session.status) ? this.clock.now() : null);
    return {
      session_id: sessionId,
      total_events: total,
      violation_count: violations,
      violations_by_type: Object.fromEntries(byType.map((g) => [g.eventType, g._count._all])),
      first_violation_at: range._min.createdAt?.toISOString() ?? null,
      last_violation_at: range._max.createdAt?.toISOString() ?? null,
      session_duration_minutes: end
        ? Math.round(((end.getTime() - session.startedAt.getTime()) / 60_000) * 10) / 10
        : null,
      integrity_score: integrityScore(violations),
    };
  }

  // ── A signed-in person's own assignments ───────────────────────────────────

  /** Whose assignments these are: theirs by account, or sent to their email address. */
  private mine(user: AuthenticatedUser): Prisma.AssessmentAssignmentWhereInput {
    return {
      OR: [{ userId: user.id }, { email: user.email.toLowerCase() }],
      distribution: { status: { not: AssessmentDistributionStatus.DRAFT } },
    };
  }

  async myAssignments(user: AuthenticatedUser, query: MyAssignmentsQueryDto) {
    await this.assignOpenCohortAssessments(user.id);
    const where: Prisma.AssessmentAssignmentWhereInput = {
      ...this.mine(user),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.assessmentAssignment.findMany({
        where,
        include: myAssignmentInclude,
        orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessmentAssignment.count({ where }),
    ]);
    return listOf('assignments', rows.map(presentMyAssignment), total, query);
  }

  /**
   * One of the signed-in person's assignments, as a row of `myAssignments`. Someone else's
   * assignment is not found, the same as one that does not exist.
   */
  async myAssignment(user: AuthenticatedUser, id: string) {
    const row = await this.db.assessmentAssignment.findFirst({
      where: { ...this.mine(user), id },
      include: myAssignmentInclude,
    });
    if (!row) throw DomainError.notFound('Assignment not found');
    return presentMyAssignment(row);
  }

  /** A student who joined a cohort after its assessment was published still gets it. */
  private async assignOpenCohortAssessments(userId: string): Promise<void> {
    const student = await this.db.student.findUnique({
      where: { userId },
      select: { cohortId: true, trackId: true, status: true },
    });
    if (!student?.cohortId || !isAssessmentEligible(student.status)) return;
    const missing = await this.db.assessmentDistribution.findMany({
      where: {
        status: AssessmentDistributionStatus.ACTIVE,
        targetType: AssessmentTargetType.GROUP,
        cohortId: student.cohortId,
        OR: [{ trackId: null }, ...(student.trackId ? [{ trackId: student.trackId }] : [])],
        assessment: { variant: { not: APPLICATION_VARIANT } },
        assignments: { none: { userId } },
      },
      select: { id: true, assessmentId: true, cohortId: true, trackId: true },
    });
    const now = this.clock.now();
    for (const distribution of missing) {
      await this.distributions.assignStudents(distribution, now, userId);
    }
  }

  // ── Expiry ─────────────────────────────────────────────────────────────────

  /**
   * Run by the worker every minute: takes cohort assessments back from people who are not
   * enrolled, ends attempts whose time ran out (marking what was saved) and closes assignments
   * whose window passed.
   */
  async sweep(): Promise<number> {
    const now = this.clock.now();
    // First, so an attempt left open by someone who has withdrawn is closed, not marked.
    const released = await this.releaseLeavers();
    const overdue = await this.db.assessmentSession.findMany({
      where: { status: { in: OPEN }, expiresAt: { lt: new Date(now.getTime() - SUBMIT_GRACE_MS) } },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: SWEEP_BATCH,
    });
    for (const session of overdue) await this.expire(session.id);

    const lapsed = await this.db.assessmentAssignment.updateMany({
      where: {
        status: AssessmentAssignmentStatus.ASSIGNED,
        distribution: {
          OR: [
            { status: AssessmentDistributionStatus.CLOSED },
            { status: AssessmentDistributionStatus.ACTIVE, availableUntil: { lt: now } },
          ],
        },
      },
      data: { status: AssessmentAssignmentStatus.EXPIRED },
    });
    return released + overdue.length + lapsed.count;
  }

  /**
   * Ends an attempt nobody submitted in time. The answers saved before the deadline are marked
   * exactly as a submission would be, so closing the page costs the taker nothing they had
   * saved; the marking is flagged `auto_submitted`. An attempt with nothing saved has nothing
   * to mark: it is `EXPIRED`, still counts as an attempt, and the assignment reopens only if
   * attempts remain and the window is still open.
   */
  @Transactional()
  private async expire(sessionId: string): Promise<Ended> {
    const now = this.clock.now();
    // Whoever notices the deadline first (the worker, a poll, a late submission) does this once.
    await this.db
      .$queryRaw`SELECT id FROM assessment_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
    const session = await this.db.assessmentSession.findUnique({
      where: { id: sessionId },
      include: { distribution: true, assignment: true },
    });
    if (!session || !OPEN.includes(session.status)) return 'unchanged';

    const saved = session.answers as AnswerMap;
    if (Object.values(saved).some(isGiven)) {
      await this.markAttempt(session, saved, true);
      return 'marked';
    }

    await this.db.assessmentSession.update({
      where: { id: sessionId },
      data: { status: AssessmentSessionStatus.EXPIRED, completedAt: now },
    });
    const { distribution, assignment } = session;
    const canRetry =
      assignment.attemptsUsed < distribution.maxAttempts &&
      distribution.status === AssessmentDistributionStatus.ACTIVE &&
      (!distribution.availableUntil || now <= distribution.availableUntil);
    await this.db.assessmentAssignment.updateMany({
      where: {
        id: assignment.id,
        status: {
          in: [AssessmentAssignmentStatus.STARTED, AssessmentAssignmentStatus.IN_PROGRESS],
        },
      },
      data: {
        status: canRetry ? AssessmentAssignmentStatus.ASSIGNED : AssessmentAssignmentStatus.EXPIRED,
      },
    });
    return 'expired';
  }

  // ── People who are no longer enrolled ──────────────────────────────────────

  /**
   * Takes a cohort's assessments back from people who are not its enrolled students: someone
   * who has withdrawn or graduated, or who was assigned before they were enrolled. An
   * assignment never started is removed, so nothing reminds them or reports it closed and
   * staff counts stop including them. One with an attempt is kept for its score and closed
   * (`EXPIRED`); an attempt still open is ended without marking.
   *
   * Called when a student's status changes (`userId`) and by the worker for everyone, which
   * also repairs assignments made under the old rule. Assessments sent to a named person
   * (`INDIVIDUAL`) and applicants' entry tests are left alone.
   */
  async releaseLeavers(userId?: string): Promise<number> {
    const rows = await this.db.assessmentAssignment.findMany({
      where: {
        status: { in: OPEN_ASSIGNMENT },
        applicationId: null,
        ...(userId ? { userId } : { userId: { not: null } }),
        user: { student: NOT_ASSESSMENT_ELIGIBLE },
        distribution: {
          targetType: AssessmentTargetType.GROUP,
          assessment: { variant: { not: APPLICATION_VARIANT } },
        },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: SWEEP_BATCH,
    });
    for (const row of rows) await this.release(row.id);
    return rows.length;
  }

  @Transactional()
  private async release(assignmentId: string): Promise<void> {
    await this.db
      .$queryRaw`SELECT id FROM assessment_assignments WHERE id = ${assignmentId}::uuid FOR UPDATE`;
    const assignment = await this.db.assessmentAssignment.findUnique({
      where: { id: assignmentId },
      select: { status: true, attemptsUsed: true },
    });
    if (!assignment || !OPEN_ASSIGNMENT.includes(assignment.status)) return;
    if (assignment.attemptsUsed === 0) {
      await this.db.assessmentAssignment.delete({ where: { id: assignmentId } });
      return;
    }
    await this.db.assessmentSession.updateMany({
      where: { assignmentId, status: { in: OPEN } },
      data: { status: AssessmentSessionStatus.EXPIRED, completedAt: this.clock.now() },
    });
    await this.db.assessmentAssignment.update({
      where: { id: assignmentId },
      data: { status: AssessmentAssignmentStatus.EXPIRED },
    });
  }

  // ── Access ─────────────────────────────────────────────────────────────────

  /**
   * A signed-in taker's session answers only to them. An applicant's session has no account
   * behind it, so holding its id is the proof. Staff may look (`readOnly`) but not act.
   */
  private async sessionOf(
    sessionId: string,
    user: AuthenticatedUser | null,
    readOnly = false,
  ): Promise<SessionRow> {
    const session = await this.db.assessmentSession.findUnique({ where: { id: sessionId } });
    if (!session) throw sessionNotFound();
    if (!session.userId || session.userId === user?.id) return session;
    // Someone else's attempt: staff only, to read, and a trainer or tutor only within their scope.
    const staffLooking = readOnly && user !== null && STAFF_ROLES.includes(user.role);
    if (!staffLooking) throw sessionNotFound();
    return this.reviewed(sessionId, user);
  }

  /** An attempt a member of staff is reviewing: any for an admin, their scope for a teacher. */
  private async reviewed(sessionId: string, viewer: AuthenticatedUser): Promise<SessionRow> {
    const session = await this.db.assessmentSession.findFirst({
      where: { id: sessionId, ...sessionScope(viewer) },
    });
    if (!session) throw sessionNotFound();
    return session;
  }

  private async openSessionOf(
    sessionId: string,
    user: AuthenticatedUser | null,
  ): Promise<SessionRow> {
    const session = await this.sessionOf(sessionId, user);
    if (session.status === AssessmentSessionStatus.COMPLETED) {
      throw DomainError.conflict(ErrorCode.CONFLICT, 'This attempt has already been submitted.');
    }
    if (!OPEN.includes(session.status)) throw sessionOver();
    if (this.isOver(session, this.clock.now())) {
      const ended = await this.expire(sessionId);
      throw sessionOver(
        ended === 'marked'
          ? 'Your time for this attempt has run out. The answers you had saved were submitted.'
          : 'Your time for this attempt has run out.',
      );
    }
    return session;
  }

  private isOver(session: SessionRow, now: Date): boolean {
    return now.getTime() > session.expiresAt.getTime() + SUBMIT_GRACE_MS;
  }
}

/** Only this session's questions, each answered with text, a boolean or a list of options. */
function checkAnswers(answers: Record<string, unknown>, session: SessionRow): AnswerMap {
  const known = new Set(session.questionOrder);
  const checked: AnswerMap = {};
  for (const [key, value] of Object.entries(answers)) {
    if (!known.has(key)) {
      throw DomainError.validation(
        'answers',
        `"${key.slice(0, 40)}" is not a question in this assessment.`,
      );
    }
    if (typeof value === 'boolean') checked[key] = value;
    else if (typeof value === 'string' && value.length <= MAX_ANSWER_CHARS) checked[key] = value;
    else if (
      Array.isArray(value) &&
      value.length <= MAX_CHOICES &&
      value.every((v): v is string => typeof v === 'string' && v.length <= MAX_ANSWER_CHARS)
    )
      checked[key] = value;
    else
      throw DomainError.validation(
        'answers',
        'Each answer must be text, true/false or a list of options.',
      );
  }
  return checked;
}

/** The order this attempt is taken in. Shuffling never mixes an entry test's two sections. */
function questionOrder(
  questions: { key: string; section: string | null }[],
  seed: string | null,
): string[] {
  const sections = new Map<string | null, string[]>();
  for (const { key, section } of questions) {
    sections.set(section, [...(sections.get(section) ?? []), key]);
  }
  return [...sections.values()].flatMap((keys) => (seed ? seededShuffle(keys, seed) : keys));
}

function presentStarted(
  session: SessionRow,
  questions: Prisma.AssessmentQuestionGetPayload<object>[],
  distribution: DistributionRow,
) {
  const byKey = new Map(questions.map((question) => [question.key, question]));
  return {
    session_id: session.id,
    assignment_id: session.assignmentId,
    assessment_id: session.assessmentId,
    status: session.status,
    time_limit_minutes: session.timeLimitMinutes,
    expires_at: session.expiresAt.toISOString(),
    started_at: session.startedAt.toISOString(),
    total_questions: session.questionOrder.length,
    question_order: session.questionOrder,
    // Never the right answer or the explanation: those stay on the server until marking.
    questions: Object.fromEntries(
      session.questionOrder.flatMap((key) => {
        const question = byKey.get(key);
        if (!question) return [];
        const options = question.options as string[];
        return [
          [
            key,
            {
              id: key,
              type: question.type,
              question: question.question,
              options:
                distribution.shuffleOptions &&
                (question.type === 'multiple_choice' || question.type === 'multiple_selection')
                  ? seededShuffle(options, `${session.id}:${key}`)
                  : options,
              difficulty: question.difficulty,
              topic: question.topic,
              section: question.section,
            },
          ],
        ];
      }),
    ),
    is_proctored: distribution.isProctored,
    /** What has been saved so far, so a resumed attempt picks up where it stopped. */
    answers: session.answers as AnswerMap,
  };
}

/** Whether a marking was made on expiry, from the task that recorded it. */
function autoSubmitted(task: { result: unknown } | null): boolean {
  const result = task?.result;
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { auto_submitted?: unknown }).auto_submitted === true
  );
}

function presentSubmitted(session: SessionRow, taskId: string | null, onExpiry: boolean) {
  return {
    session_id: session.id,
    assignment_id: session.assignmentId,
    assessment_id: session.assessmentId,
    status: session.status,
    task_id: taskId,
    /** True when the time ran out and the answers saved by then were marked. */
    auto_submitted: onExpiry,
    message: onExpiry
      ? 'Your time ran out. The answers you had saved were submitted and marked.'
      : 'Your assessment has been submitted.',
  };
}

function presentEvent(event: Prisma.AssessmentProctoringEventGetPayload<object>) {
  return {
    event_id: event.id,
    session_id: event.sessionId,
    event_type: event.eventType,
    event_data: (event.eventData as Record<string, unknown> | null) ?? null,
    is_violation: event.isViolation,
    timestamp: event.createdAt.toISOString(),
  };
}
