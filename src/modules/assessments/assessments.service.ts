import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Queue } from 'bullmq';
import { DomainError } from '../../common/errors/domain.error';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ASSESSMENTS_QUEUE, JOB_GENERATE_ASSESSMENT } from '../../core/queue/queue.constants';
import type { Prisma } from '../../generated/prisma/client';
import {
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
import { type QuestionResult, round2 } from './scoring';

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

  async list(query: ListAssessmentsQueryDto) {
    const where: Prisma.AssessmentWhereInput = {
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
        include: { _count: { select: { questions: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.assessment.count({ where }),
    ]);
    const stats = await this.scoreStats(rows.map((r) => r.id));
    return listOf(
      'assessments',
      rows.map((row) => ({
        ...presentAssessment(row, row._count.questions),
        ...presentStats(stats.get(row.id)),
        // The list never carries the questions; open one assessment to read them.
        questions: {},
        scores: [],
      })),
      total,
      query,
    );
  }

  /**
   * Staff get the questions with their answers and the recent scores. Anyone else gets the
   * outline only: the questions reach a taker through their session, never ahead of it.
   */
  async get(id: string, staff: boolean) {
    const row = await this.db.assessment.findUnique({
      where: { id },
      include: { questions: { orderBy: { position: 'asc' } } },
    });
    if (!row || (!staff && row.status !== AssessmentStatus.READY)) throw notFound();

    const base = presentAssessment(row, row.questions.length);
    if (!staff) return { ...base, ...presentStats(undefined), questions: {}, scores: [] };

    const [stats, scores] = await Promise.all([
      this.scoreStats([id]),
      this.db.assessmentScore.findMany({
        where: { assessmentId: id },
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
  async generate(input: GenerateAssessmentDto, userId: string) {
    await this.assertTargets(input.cohort_id, input.track_id);
    const { taskId } = await this.createGeneration(input, userId);
    await this.enqueueGeneration([taskId]);
    return {
      task_id: taskId,
      status: AssessmentTaskStatus.PENDING,
      message: 'Your assessment is being generated. This usually takes under a minute.',
    };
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
    await this.db.assessment.create({
      data: {
        id: assessmentId,
        courseType: input.course_type,
        difficulty: input.difficulty,
        questionType: input.question_type,
        candidateLevel: meaningful(input.candidate_level),
        focusAreas: (input.focus_areas ?? [])
          .map((area) => meaningful(area))
          .filter((area): area is string => area !== null),
        variant: input.variant ?? 'track',
        numQuestions: input.num_questions,
        estimatedDuration: Math.max(5, Math.ceil(input.num_questions * MINUTES_PER_QUESTION)),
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
      result: task.result ?? null,
      error: task.error,
      error_details: null,
    };
  }

  async scoresFor(assessmentId: string, query: ListScoresQueryDto) {
    const exists = await this.db.assessment.count({ where: { id: assessmentId } });
    if (!exists) throw notFound();
    return this.scores({ assessmentId }, query);
  }

  allScores(query: ListScoresQueryDto) {
    return this.scores({}, query);
  }

  async latestScore(assessmentId: string) {
    const score = await this.db.assessmentScore.findFirst({
      where: { assessmentId },
      include: { assessment: { select: { courseType: true, difficulty: true } } },
      orderBy: { scoredAt: 'desc' },
    });
    if (!score) throw DomainError.notFound('No score yet for this assessment');
    return presentScore(score);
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
    return listOf('scores', rows.map(presentScore), total, query, {
      average_score: round2(average._avg.scorePercentage ?? 0),
      pass_rate: total === 0 ? 0 : round2((passed / total) * 100),
    });
  }

  private async scoreStats(ids: string[]): Promise<Map<string, Stats>> {
    const stats = new Map<string, Stats>();
    if (!ids.length) return stats;
    const [grouped, latest] = await Promise.all([
      this.db.assessmentScore.groupBy({
        by: ['assessmentId'],
        where: { assessmentId: { in: ids } },
        _count: { _all: true },
        _max: { scorePercentage: true },
      }),
      this.db.assessmentScore.findMany({
        where: { assessmentId: { in: ids } },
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

  private async assertTargets(cohortId?: string, trackId?: string): Promise<void> {
    const [cohort, track] = await Promise.all([
      cohortId ? this.db.cohort.count({ where: { id: cohortId } }) : 1,
      trackId ? this.db.track.count({ where: { id: trackId } }) : 1,
    ]);
    if (!cohort) throw DomainError.validation('cohort_id', 'That cohort does not exist.');
    if (!track) throw DomainError.validation('track_id', 'That track does not exist.');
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
    explanation: question.explanation,
    difficulty: question.difficulty,
    topic: question.topic,
  };
}

function presentScore(score: ScoreRow) {
  return {
    id: score.id,
    assessment_id: score.assessmentId,
    session_id: score.sessionId,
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
