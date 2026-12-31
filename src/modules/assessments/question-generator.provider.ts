import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../config';
import { ClaudeQuestionGenerator } from './generator/claude-question-generator';
import { FakeQuestionGenerator } from './generator/fake-question-generator';
import { GoogleQuestionGenerator } from './generator/google-question-generator';
import { OpenAiQuestionGenerator } from './generator/openai-question-generator';
import { QuestionGenerator } from './generator/question-generator';

/**
 * `AI_PROVIDER` picks who writes the questions: Google, Anthropic, OpenAI or Azure OpenAI, or
 * canned ones (`fake`) for tests. Every provider gets the same prompt and returns the same
 * shape, so the rest of the service never knows which one ran.
 */
export const questionGeneratorProvider: Provider = {
  provide: QuestionGenerator,
  inject: [ConfigService],
  useFactory: (config: ConfigService): QuestionGenerator => {
    switch (config.getOrThrow<AssessmentConfig>('assessment').ai.provider) {
      case 'google':
        return new GoogleQuestionGenerator(config);
      case 'anthropic':
        return new ClaudeQuestionGenerator(config);
      case 'openai':
      case 'azure-openai':
        return new OpenAiQuestionGenerator(config);
      case 'fake':
        return new FakeQuestionGenerator();
    }
  },
};
