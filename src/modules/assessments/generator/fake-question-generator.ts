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
    const raw: RawQuestion[] = Array.from({ length: spec.numQuestions }, (_, i) => {
      const n = i + 1;
      const trueFalse =
        spec.questionType === 'true_false' || (spec.questionType === 'mixed' && n % 3 === 0);
      return trueFalse
        ? {
            type: 'true_false',
            question: `Sample statement ${n} about ${spec.courseType} is correct.`,
            options: ['True', 'False'],
            correct_option_index: n % 2 === 0 ? 0 : 1,
            explanation: `Sample explanation ${n}.`,
            difficulty: spec.difficulty,
            topic: spec.focusAreas[i % Math.max(spec.focusAreas.length, 1)] ?? spec.courseType,
          }
        : {
            type: 'multiple_choice',
            question: `Sample question ${n} about ${spec.courseType}?`,
            options: [`Option A${n}`, `Option B${n}`, `Option C${n}`, `Option D${n}`],
            correct_option_index: i % 4,
            explanation: `Sample explanation ${n}.`,
            difficulty: spec.difficulty,
            topic: spec.focusAreas[i % Math.max(spec.focusAreas.length, 1)] ?? spec.courseType,
          };
    });
    return Promise.resolve(checkQuestions(raw, spec));
  }
}
