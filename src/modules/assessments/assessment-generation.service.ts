import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import {
  AssessmentStatus,
  AssessmentTaskKind,
  AssessmentTaskStatus,
} from '../../generated/prisma/enums';
import {
  type GeneratedQuestion,
  GenerationError,
  type GenerationSpec,
  QuestionGenerator,
  type Section,
} from './generator/question-generator';
import { syllabusTopics } from './topics';
import { APPLICATION_VARIANT } from './variant';

type SectionQuestion = GeneratedQuestion & { section: Section | null };

/** How many syllabus titles go to the generator as context. */
const MAX_SYLLABUS_TITLES = 20;

/**
 * Runs one generation task: asks the generator for questions, stores them and marks the
 * assessment ready. Called by the worker; safe to call again for the same task.
 */
@Injectable()
export class AssessmentGenerationService extends PrismaRepository {
  private readonly logger = new Logger(AssessmentGenerationService.name);

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly generator: QuestionGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /**
   * @param finalAttempt when false, a failure that might pass next time is rethrown so the
   * queue retries; when true it is recorded as the task's failure.
   */
  async run(taskId: string, finalAttempt: boolean): Promise<'done' | 'failed' | 'skipped'> {
    const task = await this.db.assessmentTask.findUnique({ where: { id: taskId } });
    if (
      !task ||
      task.kind !== AssessmentTaskKind.GENERATE ||
      !task.assessmentId ||
      task.status === AssessmentTaskStatus.COMPLETED ||
      task.status === AssessmentTaskStatus.FAILED
    ) {
      return 'skipped';
    }
    const assessment = await this.db.assessment.findUnique({
      where: { id: task.assessmentId },
      include: { track: { select: { name: true, syllabus: true } } },
    });
    if (!assessment) return 'skipped';

    await this.db.assessmentTask.update({
      where: { id: taskId },
      data: { status: AssessmentTaskStatus.PROCESSING, startedAt: this.clock.now() },
    });

    const syllabus = syllabusTopics(assessment.track?.syllabus);
    const entryTest =
      assessment.knowledgeQuestions !== null && assessment.aptitudeQuestions !== null;
    // A track test keeps to the topics staff chose. Anything else in `focusAreas` is guidance.
    const chosen = new Set(assessment.focusAreas);
    const topics =
      entryTest || assessment.variant === APPLICATION_VARIANT
        ? []
        : syllabus.filter(({ title }) => chosen.has(title));
    const whole: GenerationSpec = {
      courseType: assessment.courseType,
      difficulty: assessment.difficulty,
      questionType: assessment.questionType,
      numQuestions: assessment.numQuestions,
      candidateLevel: assessment.candidateLevel,
      focusAreas: assessment.focusAreas,
      variant: assessment.variant,
      trackName: assessment.track?.name ?? null,
      syllabusTitles: syllabus.slice(0, MAX_SYLLABUS_TITLES).map(({ title }) => title),
      section: null,
      topics,
      offset: 0,
    };
    const parts: GenerationSpec[] = entryTest
      ? [
          { ...whole, section: 'track_knowledge', numQuestions: assessment.knowledgeQuestions! },
          {
            ...whole,
            section: 'aptitude',
            numQuestions: assessment.aptitudeQuestions!,
            offset: assessment.knowledgeQuestions!,
          },
        ]
      : [whole];

    let questions: SectionQuestion[];
    try {
      const written = await Promise.all(parts.map((part) => this.generator.generate(part)));
      questions = written.flatMap((list, index) =>
        list.map((question) => ({ ...question, section: parts[index].section })),
      );
    } catch (err) {
      const failure =
        err instanceof GenerationError
          ? err
          : new GenerationError('Question generation failed unexpectedly.', true);
      this.logger.warn({ taskId, err, retryable: failure.retryable }, 'Question generation failed');
      if (failure.retryable && !finalAttempt) throw failure;
      await this.fail(taskId, assessment.id, failure.message);
      return 'failed';
    }

    await this.store(taskId, assessment.id, questions);
    return 'done';
  }

  @Transactional()
  private async store(
    taskId: string,
    assessmentId: string,
    questions: SectionQuestion[],
  ): Promise<void> {
    const now = this.clock.now();
    // A retried job must not leave two sets behind.
    await this.db.assessmentQuestion.deleteMany({ where: { assessmentId } });
    await this.db.assessmentQuestion.createMany({
      data: questions.map((question, index) => ({
        id: newId(),
        assessmentId,
        key: `q${index + 1}`,
        position: index + 1,
        type: question.type,
        question: question.question,
        options: question.options,
        correctAnswer: question.correctAnswer,
        correctAnswers: question.correctAnswers,
        explanation: question.explanation,
        difficulty: question.difficulty,
        topic: question.topic,
        section: question.section,
      })),
    });
    await this.db.assessment.update({
      where: { id: assessmentId },
      data: { status: AssessmentStatus.READY, generatedAt: now, failureReason: null },
    });
    await this.db.assessmentTask.update({
      where: { id: taskId },
      data: {
        status: AssessmentTaskStatus.COMPLETED,
        finishedAt: now,
        error: null,
        result: { assessment_id: assessmentId, total_questions: questions.length },
      },
    });
  }

  @Transactional()
  private async fail(taskId: string, assessmentId: string, reason: string): Promise<void> {
    const now = this.clock.now();
    await this.db.assessment.update({
      where: { id: assessmentId },
      data: { status: AssessmentStatus.FAILED, failureReason: reason.slice(0, 500) },
    });
    await this.db.assessmentTask.update({
      where: { id: taskId },
      data: {
        status: AssessmentTaskStatus.FAILED,
        finishedAt: now,
        error: reason.slice(0, 500),
        result: { assessment_id: assessmentId },
      },
    });
  }

  /** Generation tasks that were committed but never reached the queue. */
  async findUnqueued(olderThan: Date, limit: number): Promise<string[]> {
    const rows = await this.db.assessmentTask.findMany({
      where: {
        kind: AssessmentTaskKind.GENERATE,
        status: AssessmentTaskStatus.PENDING,
        createdAt: { lt: olderThan },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => row.id);
  }
}
