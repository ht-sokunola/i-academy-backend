import { Injectable } from '@nestjs/common';
import {
  checkQuestions,
  type GeneratedQuestion,
  type GenerationSpec,
  QuestionGenerator,
  type RawQuestion,
} from './question-generator';

/** The types a mixed set goes through, in turn. */
const MIXTURE = ['multiple_choice', 'multiple_selection', 'true_false', 'short_answer'];

/**
 * Canned questions with a known answer key, so tests and local runs need no API key.
 * Question n of a multiple-choice set has option `(n - 1) % 4` as its right answer; a
 * true/false question is true when n is even; a multiple selection has its first and third options
 * right; a short answer is "Answer n" or "Reply n".
 */
@Injectable()
export class FakeQuestionGenerator extends QuestionGenerator {
  generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    const subject = spec.section === 'aptitude' ? 'reasoning' : spec.courseType;
    const chosen = spec.topics.length ? spec.topics.map(({ title }) => title) : spec.focusAreas;
    const labels = spec.section !== 'aptitude' && chosen.length ? chosen : [subject];
    const raw: RawQuestion[] = Array.from({ length: spec.numQuestions }, (_, i) => {
      // Numbered through the whole test, so an answer key holds across sections.
      const n = spec.offset + i + 1;
      const type = spec.questionType === 'mixed' ? MIXTURE[(n - 1) % 4] : spec.questionType;
      const common = {
        type,
        correct_option_indexes: [] as number[],
        accepted_answers: [] as string[],
        explanation: `Sample explanation ${n}.`,
        difficulty: spec.difficulty,
        topic: labels[i % labels.length],
      };
      const options = [`Option A${n}`, `Option B${n}`, `Option C${n}`, `Option D${n}`];
      switch (type) {
        case 'true_false':
          return {
            ...common,
            question: `Sample statement ${n} about ${subject} is correct.`,
            options: ['True', 'False'],
            correct_option_indexes: [n % 2 === 0 ? 0 : 1],
          };
        case 'multiple_selection':
          return {
            ...common,
            question: `Which of these are right for sample ${n} about ${subject}?`,
            options,
            correct_option_indexes: [0, 2],
          };
        case 'short_answer':
          return {
            ...common,
            question: `What is the answer to sample ${n} about ${subject}?`,
            options: [],
            accepted_answers: [`Answer ${n}`, `Reply ${n}`],
          };
        default:
          return {
            ...common,
            question: `Sample question ${n} about ${subject}?`,
            options,
            correct_option_indexes: [(n - 1) % 4],
          };
      }
    });
    return Promise.resolve(checkQuestions(raw, spec));
  }
}
