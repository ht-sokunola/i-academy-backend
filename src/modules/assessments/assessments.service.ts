import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Queue } from 'bullmq';
import { STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { stillActive } from '../../common/errors/in-use';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ASSESSMENTS_QUEUE, JOB_GENERATE_ASSESSMENT } from '../../core/queue/queue.constants';
import type { Prisma } from '../../generated/prisma/client';
import {
  AssessmentDistributionStatus,
  AssessmentStatus,
  AssessmentTaskKind,
  AssessmentTaskStatus,
} from '../../generated/prisma/enums';
import {
  type GenerateAssessmentDto,
  type ListAssessmentsQueryDto,
  type ListScoresQueryDto,
  listOf,
} from './assessments.dto';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { assessmentScope, notYourTrack, scoreScope, seesEverything } from './access';
import { APPLICATION_VARIANT } from './variant';
import { type QuestionResult, round2 } from './scoring';
import { syllabusTopics } from './topics';

export const GENERATE_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 15_000 },
} as const;

/** Minutes a taker gets per question when a distribution sets no time limit of its own. */
const MINUTES_PER_QUESTION = 1.5;
/** How many recent scores the staff view of one assessment carries. */
const SCORES_ON_DETAIL = 20;

type QuestionRow = Prisma.AssessmentQuestionGetPayload<object>;
type ScoreRow = Prisma.AssessmentScoreGetPayload<{
  include: { assessment: { select: { courseType: true; difficulty: true } } };
}>;

const notFound = () => DomainError.notFound('Assessment not found');

/** What decides whether an assessment may be deleted. */
const deletability = {
  distributions: {
    where: { status: AssessmentDistributionStatus.ACTIVE },
    select: { id: true },
    take: 1,
  },
  _count: { select: { sessions: true, scores: true } },
} satisfies Prisma.AssessmentInclude;

/** Why this person cannot delete this assessment, or null when they can. */
function deleteBlock(
  row: Prisma.AssessmentGetPayload<{ include: typeof deletability }>,
  viewer: AuthenticatedUser,
): string | null {
  if (!seesEverything(viewer) && row.createdById !== viewer.id) {
    return 'Only an admin or the person who made this assessment can delete it.';
  }
  if (row.status === AssessmentStatus.GENERATING) return 'Its questions are still being written.';
  if (row.distributions.length) return 'It is open to takers. Close it first.';
  if (row._count.sessions || row._count.scores) return 'People have already taken it.';
  return null;
}

const SORT: Record<
  NonNullable<ListAssessmentsQueryDto['sort']>,
  (order: SortOrder) => Prisma.AssessmentOrderByWithRelationInput
> = {
  course_type: (courseType) => ({ courseType }),
  difficulty: (difficulty) => ({ difficulty }),
  estimated_duration: (estimatedDuration) => ({ estimatedDuration }),
  question_type: (questionType) => ({ questionType }),
  num_questions: (numQuestions) => ({ numQuestions }),
  created_at: (createdAt) => ({ createdAt }),
};

@Injectable()
export class AssessmentsService extends PrismaRepository {
  private readonly logger = new Logger(AssessmentsService.name);

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @InjectQueue(ASSESSMENTS_QUEUE) private readonly queue: Queue,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  async list(query: ListAssessmentsQueryDto, viewer: AuthenticatedUser) {
    const where: Prisma.AssessmentWhereInput = {
      AND: [assessmentScope(viewer)],
      ...(query.course_type ? { courseType: query.course_type } : {}),
      ...(query.difficulty ? { difficulty: query.difficulty } : {}),
      ...(query.question_type ? { questionType: query.question_type } : {}),
      ...(query.candidate_level ? { candidateLevel: query.candidate_level } : {}),
      ...(query.search
        ? {
            OR: [
              { courseType: { contains: query.search, mode: 'insensitive' } },
              { track: { name: { contains: query.search, mode: 'insensitive' } } },
              { cohort: { name: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(query.created_after || query.created_before
        ? {
            createdAt: {
              ...(query.created_after ? { gte: new Date(query.created_after) } : {}),
              ...(query.created_before ? { lte: new Date(query.created_before) } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.assessment.findMany({
        where,
        include: {
          ...deletability,
          _count: { select: { ...deletability._count.select, questions: true } },
        },
        orderBy: sortedBy(query, SORT, [{ createdAt: 'desc' }, { id: 'desc' }]),
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessment.count({ where }),
    ]);
    const stats = await this.scoreStats(
      rows.map((r) => r.id),
      viewer,
    );
    return listOf(
      'assessments',
      rows.map((row) => ({
        ...presentAssessment(row, row._count.questions),
        ...presentStats(stats.get(row.id)),
        /** Why the caller cannot delete it, or null when they can. */
        delete_blocked: deleteBlock(row, viewer),
        // The list never carries the questions; open one assessment to read them.
        questions: {},
        scores: [],
      })),
      total,
      query,
    );
  }

  /**
   * Staff get the questions with their answers and the recent scores: admins for any
   * assessment, a trainer or tutor for those in their scope (`assessmentScope`) and "not found"
   * for the rest. Anyone else gets the outline only: the questions reach a taker through their
   * session, never ahead of it.
   */
  async get(id: string, viewer: AuthenticatedUser | null) {
    const staff = viewer !== null && STAFF_ROLES.includes(viewer.role);
    const row = await this.db.assessment.findFirst({
      where: { id, ...(staff ? assessmentScope(viewer) : {}) },
      include: { questions: { orderBy: { position: 'asc' } } },
    });
    if (!row || (!staff && row.status !== AssessmentStatus.READY)) throw notFound();

    const base = presentAssessment(row, row.questions.length);
    if (!staff) return { ...base, ...presentStats(undefined), questions: {}, scores: [] };

    const [stats, scores] = await Promise.all([
      this.scoreStats([id], viewer),
      this.db.assessmentScore.findMany({
        where: { assessmentId: id, ...scoreScope(viewer) },
        orderBy: { scoredAt: 'desc' },
        take: SCORES_ON_DETAIL,
      }),
    ]);
    return {
      ...base,
      ...presentStats(stats.get(id)),
      questions: Object.fromEntries(row.questions.map((q) => [q.key, presentQuestion(q)])),
      scores: scores.map((score) => ({
        id: score.id,
        assessment_id: score.assessmentId,
        session_id: score.sessionId,
        user_email: score.email,
        total_questions: score.totalQuestions,
        correct_answers: score.correctAnswers,
        incorrect_answers: score.incorrectAnswers,
        score_percentage: score.scorePercentage,
        passed: score.passed,
        detailed_results: detailedResults(row.questions, score.detailedResults),
        scored_at: score.scoredAt.toISOString(),
      })),
    };
  }

  /** Records the request and hands the writing to the worker; the caller polls the task. */
  async generate(input: GenerateAssessmentDto, user: AuthenticatedUser) {
    const track = await this.assertTargets(input.cohort_id, input.track_id);
    // A trainer or tutor writes for a track they teach, or for none (theirs alone to see).
    if (input.track_id && !seesEverything(user)) {
      const teaches = await this.db.trackTutor.count({
        where: { trackId: input.track_id, tutor: { userId: user.id } },
      });
      if (!teaches) throw notYourTrack('track_id');
    }
    const topics = this.chooseTopics(input, track?.syllabus);
    const { taskId } = await this.createGeneration({ ...input, topics }, user.id);
    await this.enqueueGeneration([taskId]);
    return {
      task_id: taskId,
      status: AssessmentTaskStatus.PENDING,
      message: 'Your assessment is being generated. This usually takes under a minute.',
    };
  }

  /** Has a failed assessment written again, as it was first asked for. */
  async retry(id: string, user: AuthenticatedUser) {
    await this.assertVisible(id, user);
    const taskId = await this.restartGeneration(id);
    await this.enqueueGeneration([taskId]);
    return {
      task_id: taskId,
      status: AssessmentTaskStatus.PENDING,
      message: 'The questions are being written again. This usually takes under a minute.',
    };
  }

  /** A new task each time: a finished one is never run again. */
  @Transactional()
  private async restartGeneration(assessmentId: string): Promise<string> {
    const restarted = await this.db.assessment.updateMany({
      where: { id: assessmentId, status: AssessmentStatus.FAILED },
      data: { status: AssessmentStatus.GENERATING, failureReason: null },
    });
    if (!restarted.count) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'Only an assessment whose questions could not be written can be tried again.',
      );
    }
    const taskId = newId();
    await this.db.assessmentTask.create({
      data: {
        id: taskId,
        kind: AssessmentTaskKind.GENERATE,
        assessmentId,
        createdAt: this.clock.now(),
      },
    });
    return taskId;
  }

  /**
   * Records an assessment to be written and its task. The caller queues the task once its own
   * transaction has committed (`enqueueGeneration`). `userId` is null for the ones the portal
   * makes by itself.
   */
  @Transactional()
  async createGeneration(input: GenerateAssessmentDto, userId: string | null) {
    const assessmentId = newId();
    const taskId = newId();
    const now = this.clock.now();
    const entryTest = input.variant === APPLICATION_VARIANT;
    const knowledge = entryTest ? (input.knowledge_questions ?? 0) : null;
    const aptitude = entryTest ? (input.aptitude_questions ?? 0) : null;
    const total = entryTest ? knowledge! + aptitude! : (input.num_questions ?? 0);
    await this.db.assessment.create({
      data: {
        id: assessmentId,
        courseType: input.course_type,
        difficulty: input.difficulty,
        questionType: input.question_type,
        candidateLevel: meaningful(input.candidate_level),
        focusAreas: (input.topics ?? input.focus_areas ?? [])
          .map((area) => meaningful(area))
          .filter((area): area is string => area !== null),
        variant: input.variant ?? 'track',
        numQuestions: total,
        knowledgeQuestions: knowledge,
        aptitudeQuestions: aptitude,
        estimatedDuration: Math.max(5, Math.ceil(total * MINUTES_PER_QUESTION)),
        cohortId: input.cohort_id ?? null,
        trackId: input.track_id ?? null,
        createdById: userId,
        createdAt: now,
      },
    });
    await this.db.assessmentTask.create({
      data: { id: taskId, kind: AssessmentTaskKind.GENERATE, assessmentId, createdAt: now },
    });
    return { assessmentId, taskId };
  }

  /** Call after commit. A failure is logged, not thrown: the worker's sweep picks the task up. */
  async enqueueGeneration(taskIds: readonly string[]): Promise<void> {
    if (!taskIds.length) return;
    try {
      await this.queue.addBulk(
        taskIds.map((taskId) => ({
          name: JOB_GENERATE_ASSESSMENT,
          data: { taskId },
          opts: { ...GENERATE_JOB_OPTIONS, jobId: taskId },
        })),
      );
    } catch (err) {
      this.logger.error({ err, count: taskIds.length }, 'Enqueue failed; the sweep will retry');
    }
  }

  async task(id: string) {
    const task = await this.db.assessmentTask.findUnique({ where: { id } });
    if (!task) throw DomainError.notFound('Task not found');
    return {
      task_id: task.id,
      kind: task.kind,
      status: task.status,
      result: task.result as Record<string, unknown> | null,
      error: task.error,
      error_details: null,
    };
  }

  async scoresFor(assessmentId: string, query: ListScoresQueryDto, viewer: AuthenticatedUser) {
    await this.assertVisible(assessmentId, viewer);
    return this.scores({ assessmentId, ...scoreScope(viewer) }, query);
  }

  allScores(query: ListScoresQueryDto, viewer: AuthenticatedUser) {
    return this.scores(scoreScope(viewer), query);
  }

  async latestScore(assessmentId: string, viewer: AuthenticatedUser) {
    await this.assertVisible(assessmentId, viewer);
    const score = await this.db.assessmentScore.findFirst({
      where: { assessmentId, ...scoreScope(viewer) },
      include: { assessment: { select: { courseType: true, difficulty: true } } },
      orderBy: { scoredAt: 'desc' },
    });
    if (!score) throw DomainError.notFound('No score yet for this assessment');
    return presentScore(score, await this.markedOnExpiry([score.sessionId]));
  }

  private async scores(base: Prisma.AssessmentScoreWhereInput, query: ListScoresQueryDto) {
    const where: Prisma.AssessmentScoreWhereInput = {
      ...base,
      ...(query.passed !== undefined ? { passed: query.passed } : {}),
      ...(query.min_score !== undefined || query.max_score !== undefined
        ? {
            scorePercentage: {
              ...(query.min_score !== undefined ? { gte: query.min_score } : {}),
              ...(query.max_score !== undefined ? { lte: query.max_score } : {}),
            },
          }
        : {}),
    };
    const [rows, total, average, passed] = await Promise.all([
      this.db.assessmentScore.findMany({
        where,
        include: { assessment: { select: { courseType: true, difficulty: true } } },
        orderBy: [{ scoredAt: query.sort_order ?? 'desc' }, { id: query.sort_order ?? 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessmentScore.count({ where }),
      this.db.assessmentScore.aggregate({ where, _avg: { scorePercentage: true } }),
      this.db.assessmentScore.count({ where: { ...where, passed: true } }),
    ]);
    const onExpiry = await this.markedOnExpiry(rows.map((row) => row.sessionId));
    return listOf(
      'scores',
      rows.map((row) => presentScore(row, onExpiry)),
      total,
      query,
      {
        average_score: round2(average._avg.scorePercentage ?? 0),
        pass_rate: total === 0 ? 0 : round2((passed / total) * 100),
      },
    );
  }

  /**
   * Of these attempts, the ones marked because their time ran out (from the answers saved by
   * then) and not because the taker handed them in. The marking's task carries the flag.
   */
  private async markedOnExpiry(sessionIds: (string | null)[]): Promise<Set<string>> {
    const ids = sessionIds.filter((id): id is string => id !== null);
    if (!ids.length) return new Set();
    const tasks = await this.db.assessmentTask.findMany({
      where: {
        sessionId: { in: ids },
        kind: AssessmentTaskKind.SCORE,
        result: { path: ['auto_submitted'], equals: true },
      },
      select: { sessionId: true },
    });
    return new Set(tasks.flatMap((task) => (task.sessionId ? [task.sessionId] : [])));
  }

  /** Deletes an assessment that is not open and that nobody has taken. */
  @Transactional()
  async remove(id: string, viewer: AuthenticatedUser): Promise<void> {
    await this.db.$queryRaw`SELECT 1 FROM "assessments" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const assessment = await this.db.assessment.findFirst({
      where: { id, ...assessmentScope(viewer) },
      include: deletability,
    });
    if (!assessment) throw notFound();
    const blocked = deleteBlock(assessment, viewer);
    if (blocked) throw stillActive(blocked);
    await this.db.assessmentTask.deleteMany({ where: { assessmentId: id } });
    await this.db.assessmentDistribution.deleteMany({ where: { assessmentId: id } });
    await this.db.assessment.delete({ where: { id } });
  }

  private async assertVisible(assessmentId: string, viewer: AuthenticatedUser): Promise<void> {
    const visible = await this.db.assessment.count({
      where: { id: assessmentId, ...assessmentScope(viewer) },
    });
    if (!visible) throw notFound();
  }

  private async scoreStats(ids: string[], viewer: AuthenticatedUser): Promise<Map<string, Stats>> {
    const stats = new Map<string, Stats>();
    if (!ids.length) return stats;
    const scope = scoreScope(viewer);
    const [grouped, latest] = await Promise.all([
      this.db.assessmentScore.groupBy({
        by: ['assessmentId'],
        where: { assessmentId: { in: ids }, ...scope },
        _count: { _all: true },
        _max: { scorePercentage: true },
      }),
      this.db.assessmentScore.findMany({
        where: { assessmentId: { in: ids }, ...scope },
        orderBy: [{ assessmentId: 'asc' }, { scoredAt: 'desc' }],
        distinct: ['assessmentId'],
        select: { assessmentId: true, scorePercentage: true, passed: true },
      }),
    ]);
    const latestById = new Map(latest.map((score) => [score.assessmentId, score]));
    for (const group of grouped) {
      const last = latestById.get(group.assessmentId);
      stats.set(group.assessmentId, {
        attempts: group._count._all,
        best: group._max.scorePercentage,
        latest: last?.scorePercentage ?? null,
        latestPassed: last?.passed ?? null,
      });
    }
    return stats;
  }

  private async assertTargets(cohortId?: string, trackId?: string) {
    const [cohort, track] = await Promise.all([
      cohortId
        ? this.db.cohort.findUnique({
            where: { id: cohortId },
            select: { tracks: { select: { trackId: true } } },
          })
        : null,
      trackId
        ? this.db.track.findUnique({ where: { id: trackId }, select: { syllabus: true } })
        : null,
    ]);
    if (cohortId && !cohort) {
      throw DomainError.validation('cohort_id', 'That cohort does not exist.');
    }
    if (trackId && !track) throw DomainError.validation('track_id', 'That track does not exist.');
    if (cohort && trackId && !cohort.tracks.some((row) => row.trackId === trackId)) {
      throw DomainError.validation('track_id', 'That track is not offered in this cohort.');
    }
    return track;
  }

  /**
   * The topics a track test keeps to, as the syllabus spells them: those asked for, or all of
   * them. Undefined when there is nothing to choose from (no track, or an entry test, whose
   * sections are not drawn from what the track teaches).
   */
  private chooseTopics(input: GenerateAssessmentDto, syllabus: unknown): string[] | undefined {
    if (input.variant === APPLICATION_VARIANT) {
      if (!input.track_id) {
        throw DomainError.validation('track_id', 'Choose the track this entry test is for.');
      }
      if (input.topics) {
        throw DomainError.validation('topics', 'Topics are for track assessments only.');
      }
      return undefined;
    }
    const available = new Map(
      syllabusTopics(syllabus).map(({ title }) => [title.toLowerCase(), title]),
    );
    if (!input.topics) {
      const guided = (input.focus_areas ?? []).length > 0;
      return available.size && !guided ? [...available.values()] : undefined;
    }
    const chosen = new Set<string>();
    for (const asked of input.topics) {
      const title = available.get(asked.trim().toLowerCase());
      if (!title) {
        throw DomainError.validation('topics', `"${asked}" is not a topic of this track.`);
      }
      chosen.add(title);
    }
    if ((input.num_questions ?? 0) < chosen.size) {
      throw DomainError.validation(
        'num_questions',
        `Ask for at least ${chosen.size} questions, one for each topic.`,
      );
    }
    return [...chosen];
  }
}

interface Stats {
  attempts: number;
  best: number | null;
  latest: number | null;
  latestPassed: boolean | null;
}

/** The create form sends the literal placeholder "string" for fields nobody filled in. */
function meaningful(value: string | undefined): string | null {
  const text = value?.trim();
  return text && text.toLowerCase() !== 'string' ? text : null;
}

function presentAssessment(row: Prisma.AssessmentGetPayload<object>, questionCount: number) {
  return {
    assessment_id: row.id,
    course_type: row.courseType,
    difficulty: row.difficulty,
    question_type: row.questionType,
    candidate_level: row.candidateLevel,
    focus_areas: row.focusAreas,
    variant: row.variant,
    status: row.status,
    failure_reason: row.failureReason,
    cohort_id: row.cohortId,
    track_id: row.trackId,
    total_questions: questionCount,
    num_questions: row.numQuestions,
    /** The two sections of an entry test; null on any other. */
    knowledge_questions: row.knowledgeQuestions,
    aptitude_questions: row.aptitudeQuestions,
    estimated_duration: row.estimatedDuration,
    created_at: row.createdAt.toISOString(),
    generated_at: row.generatedAt?.toISOString() ?? null,
  };
}

function presentStats(stats: Stats | undefined) {
  return {
    has_score: (stats?.attempts ?? 0) > 0,
    latest_score_percentage: stats?.latest ?? null,
    latest_score_passed: stats?.latestPassed ?? null,
    attempt_count: stats?.attempts ?? 0,
    best_score_percentage: stats?.best ?? null,
  };
}

export function presentQuestion(question: QuestionRow) {
  return {
    id: question.key,
    type: question.type,
    question: question.question,
    options: question.options as string[],
    correct_answer: question.correctAnswer,
    correct_answers: question.correctAnswers.length
      ? question.correctAnswers
      : [question.correctAnswer],
    explanation: question.explanation,
    difficulty: question.difficulty,
    topic: question.topic,
    section: question.section,
  };
}

function presentScore(score: ScoreRow, onExpiry: Set<string>) {
  return {
    id: score.id,
    assessment_id: score.assessmentId,
    session_id: score.sessionId,
    /** True when the time ran out and the answers saved by then were marked. */
    auto_submitted: score.sessionId !== null && onExpiry.has(score.sessionId),
    user_email: score.email,
    course_type: score.assessment.courseType,
    difficulty: score.assessment.difficulty,
    total_questions: score.totalQuestions,
    correct_answers: score.correctAnswers,
    incorrect_answers: score.incorrectAnswers,
    score_percentage: score.scorePercentage,
    passed: score.passed,
    scored_at: score.scoredAt.toISOString(),
  };
}

/** Each question beside what the taker answered, for staff reviewing an attempt. */
function detailedResults(questions: QuestionRow[], stored: Prisma.JsonValue) {
  const results = (stored ?? {}) as unknown as Record<string, QuestionResult>;
  return Object.fromEntries(
    questions
      .filter((question) => question.key in results)
      .map((question) => [
        question.key,
        {
          ...presentQuestion(question),
          user_answer: results[question.key].answer,
          is_correct: results[question.key].is_correct,
        },
      ]),
  );
}
