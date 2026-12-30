import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../config';
import { ClaudeQuestionGenerator } from './generator/claude-question-generator';
import { FakeQuestionGenerator } from './generator/fake-question-generator';
import { QuestionGenerator } from './generator/question-generator';

/** `ASSESSMENT_GENERATOR` picks who writes the questions: Claude, or canned ones for tests. */
export const questionGeneratorProvider: Provider = {
  provide: QuestionGenerator,
  inject: [ConfigService],
  useFactory: (config: ConfigService): QuestionGenerator =>
    config.getOrThrow<AssessmentConfig>('assessment').generator === 'claude'
      ? new ClaudeQuestionGenerator(config)
      : new FakeQuestionGenerator(),
};
