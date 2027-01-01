import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentStatus,
  AssessmentTargetType,
  AssessmentTaskKind,
  AssessmentTaskStatus,
} from '../../generated/prisma/enums';
import {
  type CreateDistributionDto,
  type ListDistributionsQueryDto,
  type ListQueryDto,
  listOf,
  type UpdateDistributionDto,
} from './assessments.dto';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { assessmentScope, distributionScope, notYourTrack, seesEverything } from './access';
import { assessmentStudents } from './eligibility';
import { round2 } from './scoring';
import { APPLICATION_VARIANT } from './variant';

const include = {
  cohort: { select: { name: true } },
  track: { select: { name: true } },
} satisfies Prisma.AssessmentDistributionInclude;

type DistributionRow = Prisma.AssessmentDistributionGetPayload<{ include: typeof include }>;

interface Progress {
  total: number;
  completed: number;
  average: number | null;
}

/** What an applicant is told about the entry test waiting for them. */
export interface EntryTest {
  distributionId: string;
  title: string;
  availableFrom: Date | null;
  availableUntil: Date | null;
  timeLimitMinutes: number;
  maxAttempts: number;
  passingScore: number;
  isProctored: boolean;
  questionCount: number;
}

/** The variant of an assessment written as an entry test for applicants. */
export { APPLICATION_VARIANT };

const notFound = () => DomainError.notFound('Distribution not found');

const isStaff = (user: AuthenticatedUser | null): boolean =>
  user !== null && STAFF_ROLES.includes(user.role);

@Injectable()
export class DistributionsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /**
   * Admins see every distribution; a trainer or tutor those in their scope
   * (`distributionScope`). Anyone else sees only open ones for a cohort they name, and without
   * the progress figures: that is what an applicant's page needs to find its test.
   */
  async list(query: ListDistributionsQueryDto, viewer: AuthenticatedUser | null) {
    const staff = isStaff(viewer);
    if (!staff && !query.cohortId) {
      throw DomainError.validation('cohortId', 'Say which cohort you are looking for.');
    }
    const where: Prisma.AssessmentDistributionWhereInput = {
      ...(query.assessmentId ? { assessmentId: query.assessmentId } : {}),
      ...(query.cohortId ? { cohortId: query.cohortId } : {}),
      ...(staff ? distributionScope(viewer!) : { status: AssessmentDistributionStatus.ACTIVE }),
    };
    const [rows, total] = await Promise.all([
      this.db.assessmentDistribution.findMany({
        where,
        include,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessmentDistribution.count({ where }),
    ]);
    const progress = staff
      ? await this.progress(rows.map((r) => r.id))
      : new Map<string, Progress>();
    return listOf(
      'distributions',
      rows.map((row) => present(row, progress.get(row.id))),
      total,
      query,
    );
  }

  async get(id: string, viewer: AuthenticatedUser | null) {
    const staff = isStaff(viewer);
    const row = await this.db.assessmentDistribution.findFirst({
      where: { id, ...(staff ? distributionScope(viewer!) : {}) },
      include,
    });
    if (!row || (!staff && row.status !== AssessmentDistributionStatus.ACTIVE)) throw notFound();
    return present(row, staff ? (await this.progress([id])).get(id) : undefined);
  }

  /** As staff see it, for the answer to a change that was already allowed. */
  private async shown(id: string) {
    const row = await this.db.assessmentDistribution.findUniqueOrThrow({ where: { id }, include });
    return present(row, (await this.progress([id])).get(id));
  }

  /** The distribution, if this person may change it; "not found" otherwise. */
  private async mine<T extends Prisma.AssessmentDistributionInclude>(
    id: string,
    actor: AuthenticatedUser | undefined,
    include: T,
  ) {
    const row = await this.db.assessmentDistribution.findFirst({
      where: { id, ...(actor ? distributionScope(actor) : {}) },
      include,
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * The entry test an applicant on this cohort and track will be given: published, not past its
   * closing time, and for their track (or for every track). One that is open now wins over one
   * that opens later. Null when there is none.
   */
  async entryTestFor(cohortId: string, trackId: string | null): Promise<EntryTest | null> {
    const now = this.clock.now();
    const rows = await this.db.assessmentDistribution.findMany({
      where: {
        cohortId,
        status: AssessmentDistributionStatus.ACTIVE,
        targetType: AssessmentTargetType.GROUP,
        OR: [{ trackId: null }, ...(trackId ? [{ trackId }] : [])],
        AND: [{ OR: [{ availableUntil: null }, { availableUntil: { gt: now } }] }],
        assessment: { variant: APPLICATION_VARIANT, status: AssessmentStatus.READY },
      },
      include: {
        assessment: {
          select: { estimatedDuration: true, _count: { select: { questions: true } } },
        },
      },
      orderBy: [{ availableFrom: 'asc' }, { id: 'asc' }],
    });
    if (!rows.length) return null;
    const opensAt = (row: (typeof rows)[number]) => row.availableFrom?.getTime() ?? 0;
    const rank = (row: (typeof rows)[number]) =>
      (opensAt(row) <= now.getTime() ? 0 : 2) + (trackId && row.trackId === trackId ? 0 : 1);
    const [row] = [...rows].sort((a, b) => rank(a) - rank(b) || opensAt(a) - opensAt(b));
    return {
      distributionId: row.id,
      title: row.title,
      availableFrom: row.availableFrom,
      availableUntil: row.availableUntil,
      timeLimitMinutes: row.timeLimitMinutes ?? row.assessment.estimatedDuration,
      maxAttempts: row.maxAttempts,
      passingScore: row.passingScore,
      isProctored: row.isProctored,
      questionCount: row.assessment._count.questions,
    };
  }

  /** `actor` is absent for the entry tests the portal makes by itself. */
  @Transactional()
  async create(input: CreateDistributionDto, actor?: AuthenticatedUser) {
    const userId = actor?.id ?? null;
    const targetType = input.target_type ?? AssessmentTargetType.GROUP;
    const from = new Date(input.available_from);
    const until = new Date(input.available_until);
    assertWindow(from, until);

    const assessment = await this.db.assessment.findFirst({
      where: { id: input.assessment_id, ...(actor ? assessmentScope(actor) : {}) },
      select: { status: true },
    });
    if (!assessment)
      throw DomainError.validation('assessment_id', 'That assessment does not exist.');
    if (assessment.status !== AssessmentStatus.READY) {
      throw DomainError.unprocessable(
        ErrorCode.ASSESSMENT_NOT_READY,
        'This assessment has no questions yet. Wait for it to finish generating.',
        'assessment_id',
      );
    }

    if (targetType === AssessmentTargetType.GROUP && !input.cohort_id) {
      throw DomainError.validation('cohort_id', 'Choose the cohort this assessment is for.');
    }
    if (targetType === AssessmentTargetType.INDIVIDUAL && !input.recipients?.length) {
      throw DomainError.validation('recipients', 'Add at least one person to send this to.');
    }
    await this.assertCohortAndTrack(input.cohort_id, input.track_id);
    // A trainer or tutor gives a cohort's assessment to a track they teach, never to the whole
    // cohort: that would reach students who are not theirs.
    if (actor && !seesEverything(actor)) {
      if (targetType === AssessmentTargetType.GROUP && !input.track_id) {
        throw notYourTrack('track_id');
      }
      if (input.track_id) {
        const teaches = await this.db.trackTutor.count({
          where: { trackId: input.track_id, tutor: { userId: actor.id } },
        });
        if (!teaches) throw notYourTrack('track_id');
      }
    }

    const id = newId();
    const now = this.clock.now();
    await this.db.assessmentDistribution.create({
      data: {
        id,
        assessmentId: input.assessment_id,
        title: input.title,
        description: input.description ?? '',
        targetType,
        cohortId: input.cohort_id ?? null,
        trackId: input.track_id ?? null,
        availableFrom: from,
        availableUntil: until,
        maxAttempts: input.max_attempts ?? 1,
        timeLimitMinutes: input.time_limit_minutes ?? null,
        passingScore: input.passing_score ?? 70,
        isProctored: input.is_proctored ?? false,
        shuffleQuestions: input.shuffle_questions ?? false,
        shuffleOptions: input.shuffle_options ?? false,
        createdById: userId,
        createdAt: now,
      },
    });

    if (targetType === AssessmentTargetType.INDIVIDUAL) {
      // Named people are fixed at creation; they only see the assessment once it is published.
      const users = await this.db.user.findMany({
        where: { email: { in: input.recipients!.map((r) => r.email) } },
        select: { id: true, email: true },
      });
      const userIdByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
      await this.db.assessmentAssignment.createMany({
        data: input.recipients!.map((recipient) => ({
          id: newId(),
          distributionId: id,
          assessmentId: input.assessment_id,
          userId: userIdByEmail.get(recipient.email) ?? null,
          email: recipient.email,
          name: recipient.name,
          assignedAt: now,
        })),
        skipDuplicates: true,
      });
    }
    return this.shown(id);
  }

  @Transactional()
  async update(id: string, input: UpdateDistributionDto, actor?: AuthenticatedUser) {
    const current = await this.mine(id, actor, {});
    if (current.status === AssessmentDistributionStatus.CLOSED) {
      throw DomainError.conflict(ErrorCode.CONFLICT, 'A closed distribution cannot be changed.');
    }
    const from = input.available_from ? new Date(input.available_from) : current.availableFrom;
    const until = input.available_until ? new Date(input.available_until) : current.availableUntil;
    if (from && until) assertWindow(from, until);
    await this.assertFairToTakers(current, input, until);

    await this.db.assessmentDistribution.update({
      where: { id },
      data: {
        title: input.title,
        description: input.description,
        availableFrom: input.available_from ? from : undefined,
        availableUntil: input.available_until ? until : undefined,
        maxAttempts: input.max_attempts,
        timeLimitMinutes: input.time_limit_minutes,
        passingScore: input.passing_score,
        isProctored: input.is_proctored,
        shuffleQuestions: input.shuffle_questions,
        shuffleOptions: input.shuffle_options,
      },
    });
    return this.shown(id);
  }

  /** Once anyone has started, everyone else sits the same test, under the same rules, for as long. */
  private async assertFairToTakers(
    current: {
      id: string;
      timeLimitMinutes: number | null;
      passingScore: number;
      isProctored: boolean;
      maxAttempts: number;
      availableUntil: Date | null;
    },
    input: UpdateDistributionDto,
    until: Date | null,
  ): Promise<void> {
    const differs = <T>(next: T | undefined, now: T) => next !== undefined && next !== now;
    const field = differs(input.time_limit_minutes, current.timeLimitMinutes)
      ? 'time_limit_minutes'
      : differs(input.passing_score, current.passingScore)
        ? 'passing_score'
        : differs(input.is_proctored, current.isProctored)
          ? 'is_proctored'
          : (input.max_attempts ?? current.maxAttempts) < current.maxAttempts
            ? 'max_attempts'
            : until && (!current.availableUntil || until < current.availableUntil)
              ? 'available_until'
              : null;
    if (!field) return;
    if (await this.db.assessmentSession.count({ where: { distributionId: current.id } })) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'People have already started this test. Its time limit, pass mark and proctoring are fixed, and it can’t close earlier or allow fewer attempts.',
        field,
      );
    }
  }

  /**
   * Opens the distribution and, for a cohort, assigns its enrolled students. Applicants are not assigned
   * here: applications keep arriving afterwards, so each is assigned when they start.
   */
  @Transactional()
  async publish(id: string, actor?: AuthenticatedUser) {
    const row = await this.mine(id, actor, { assessment: { select: { variant: true } } });
    if (row.status === AssessmentDistributionStatus.CLOSED) {
      throw DomainError.conflict(ErrorCode.CONFLICT, 'A closed distribution cannot be published.');
    }

    const now = this.clock.now();
    let assigned = 0;
    if (row.status === AssessmentDistributionStatus.DRAFT) {
      await this.db.assessmentDistribution.update({
        where: { id },
        data: { status: AssessmentDistributionStatus.ACTIVE, publishedAt: now },
      });
      // An entry test is for applicants, who are assigned as they start; the cohort's enrolled
      // students are not handed it.
      if (
        row.targetType === AssessmentTargetType.GROUP &&
        row.cohortId &&
        row.assessment.variant !== APPLICATION_VARIANT
      ) {
        assigned = await this.assignStudents(row, now);
      }
    }

    const taskId = newId();
    await this.db.assessmentTask.create({
      data: {
        id: taskId,
        kind: AssessmentTaskKind.PUBLISH,
        status: AssessmentTaskStatus.COMPLETED,
        distributionId: id,
        assessmentId: row.assessmentId,
        result: { distribution_id: id, assignments_created: assigned },
        createdAt: now,
        startedAt: now,
        finishedAt: now,
      },
    });
    return {
      distribution_id: id,
      status: AssessmentDistributionStatus.ACTIVE,
      task_id: taskId,
      message:
        row.status === AssessmentDistributionStatus.DRAFT
          ? 'The assessment is now open.'
          : 'The assessment was already open.',
    };
  }

  @Transactional()
  async close(id: string, actor?: AuthenticatedUser) {
    const row = await this.mine(id, actor, {});
    if (row.status !== AssessmentDistributionStatus.CLOSED) {
      await this.db.assessmentDistribution.update({
        where: { id },
        data: { status: AssessmentDistributionStatus.CLOSED, closedAt: this.clock.now() },
      });
    }
    return this.shown(id);
  }

  async assignments(id: string, query: ListQueryDto, viewer: AuthenticatedUser) {
    const distribution = await this.db.assessmentDistribution.findFirst({
      where: { id, ...distributionScope(viewer) },
      select: { maxAttempts: true },
    });
    if (!distribution) throw notFound();
    const where = { distributionId: id };
    const [rows, total] = await Promise.all([
      this.db.assessmentAssignment.findMany({
        where,
        include: {
          sessions: { select: { id: true }, orderBy: { startedAt: 'desc' }, take: 1 },
        },
        orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessmentAssignment.count({ where }),
    ]);
    return listOf(
      'assignments',
      rows.map((row) => ({
        assignment_id: row.id,
        distribution_id: row.distributionId,
        assessment_id: row.assessmentId,
        user_id: row.userId,
        application_id: row.applicationId,
        user_email: row.email,
        user_name: row.name,
        status: row.status,
        attempts_used: row.attemptsUsed,
        max_attempts: distribution.maxAttempts,
        best_score: row.bestScore,
        latest_score: row.latestScore,
        passed: row.passed ?? false,
        assigned_at: row.assignedAt.toISOString(),
        started_at: row.startedAt?.toISOString() ?? null,
        completed_at: row.completedAt?.toISOString() ?? null,
        /** For the proctoring events and summary of the latest attempt. */
        latest_session_id: row.sessions[0]?.id ?? null,
      })),
      total,
      query,
    );
  }

  /**
   * Enrolled students of the cohort (and track, when the distribution names one) who have no
   * assignment yet. Who counts is decided in `eligibility.ts`, here and everywhere else.
   */
  async assignStudents(
    distribution: {
      id: string;
      assessmentId: string;
      cohortId: string | null;
      trackId: string | null;
    },
    now: Date,
    onlyUserId?: string,
  ): Promise<number> {
    if (!distribution.cohortId) return 0;
    const students = await this.db.student.findMany({
      where: {
        ...assessmentStudents(distribution.cohortId, distribution.trackId),
        ...(onlyUserId ? { userId: onlyUserId } : {}),
      },
      select: {
        user: {
          select: {
            id: true,
            email: true,
            profile: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!students.length) return 0;
    const created = await this.db.assessmentAssignment.createMany({
      data: students.map(({ user }) => ({
        id: newId(),
        distributionId: distribution.id,
        assessmentId: distribution.assessmentId,
        userId: user.id,
        email: user.email.toLowerCase(),
        name:
          [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.email,
        status: AssessmentAssignmentStatus.ASSIGNED,
        assignedAt: now,
      })),
      skipDuplicates: true,
    });
    return created.count;
  }

  private async progress(ids: string[]): Promise<Map<string, Progress>> {
    const progress = new Map<string, Progress>();
    if (!ids.length) return progress;
    // One after the other: this also runs inside a transaction, which has a single connection.
    const all = await this.db.assessmentAssignment.groupBy({
      by: ['distributionId'],
      where: { distributionId: { in: ids } },
      _count: { _all: true },
      _avg: { bestScore: true },
    });
    const completed = await this.db.assessmentAssignment.groupBy({
      by: ['distributionId'],
      where: { distributionId: { in: ids }, status: AssessmentAssignmentStatus.COMPLETED },
      _count: { _all: true },
    });
    const completedById = new Map(completed.map((c) => [c.distributionId, c._count._all]));
    for (const group of all) {
      progress.set(group.distributionId, {
        total: group._count._all,
        completed: completedById.get(group.distributionId) ?? 0,
        average: group._avg.bestScore === null ? null : round2(group._avg.bestScore),
      });
    }
    return progress;
  }

  private async assertCohortAndTrack(cohortId?: string, trackId?: string): Promise<void> {
    if (cohortId && !(await this.db.cohort.count({ where: { id: cohortId } }))) {
      throw DomainError.validation('cohort_id', 'That cohort does not exist.');
    }
    if (!trackId) return;
    if (!(await this.db.track.count({ where: { id: trackId } }))) {
      throw DomainError.validation('track_id', 'That track does not exist.');
    }
    if (cohortId && !(await this.db.cohortTrack.count({ where: { cohortId, trackId } }))) {
      throw DomainError.validation('track_id', 'That track is not offered in this cohort.');
    }
  }
}

function assertWindow(from: Date, until: Date): void {
  if (until.getTime() <= from.getTime()) {
    throw DomainError.validation(
      'available_until',
      'The closing time must be after the opening time.',
    );
  }
}

function present(row: DistributionRow, progress: Progress | undefined) {
  return {
    distribution_id: row.id,
    assessment_id: row.assessmentId,
    title: row.title,
    description: row.description,
    target_type: row.targetType,
    cohort_id: row.cohortId,
    cohort_name: row.cohort?.name ?? null,
    track_id: row.trackId,
    track_name: row.track?.name ?? null,
    status: row.status,
    total_assignments: progress?.total ?? 0,
    completed_assignments: progress?.completed ?? 0,
    average_score: progress?.average ?? null,
    max_attempts: row.maxAttempts,
    is_proctored: row.isProctored,
    time_limit_minutes: row.timeLimitMinutes,
    passing_score: row.passingScore,
    shuffle_questions: row.shuffleQuestions,
    shuffle_options: row.shuffleOptions,
    available_from: row.availableFrom?.toISOString() ?? null,
    available_until: row.availableUntil?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
    published_at: row.publishedAt?.toISOString() ?? null,
    closed_at: row.closedAt?.toISOString() ?? null,
  };
}
