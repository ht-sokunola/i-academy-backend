import { Injectable } from '@nestjs/common';
import {
  checkQuestions,
  type GeneratedQuestion,
  type GenerationSpec,
  QuestionGenerator,
  type RawQuestion,
} from './question-generator';

/**
 * Canned questions with a known answer key, so tests and local runs need no API key.
 * Question n of a multiple-choice set has option `(n - 1) % 4` as its right answer; a
 * true/false question is true when n is even.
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
      const trueFalse =
        spec.questionType === 'true_false' || (spec.questionType === 'mixed' && n % 3 === 0);
      return trueFalse
        ? {
            type: 'true_false',
            question: `Sample statement ${n} about ${subject} is correct.`,
            options: ['True', 'False'],
            correct_option_index: n % 2 === 0 ? 0 : 1,
            explanation: `Sample explanation ${n}.`,
            difficulty: spec.difficulty,
            topic: labels[i % labels.length],
          }
        : {
            type: 'multiple_choice',
            question: `Sample question ${n} about ${subject}?`,
            options: [`Option A${n}`, `Option B${n}`, `Option C${n}`, `Option D${n}`],
            correct_option_index: (n - 1) % 4,
            explanation: `Sample explanation ${n}.`,
            difficulty: spec.difficulty,
            topic: labels[i % labels.length],
          };
    });
    return Promise.resolve(checkQuestions(raw, spec));
  }
}
