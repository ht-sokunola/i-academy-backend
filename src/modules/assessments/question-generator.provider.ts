import type { Provider } from '@nestjs/common';
import {
  AI_BUSY_MESSAGE,
  AiBusyError,
  type AiCallLimits,
  AiCaller,
} from '../ai-provider/ai-caller';
import { AiProviderService, AiSettingsError } from '../ai-provider/ai-provider.service';
import type { AiSettings } from '../ai-provider/ai-provider.types';
import { ClaudeQuestionGenerator } from './generator/claude-question-generator';
import { FakeQuestionGenerator } from './generator/fake-question-generator';
import { GoogleQuestionGenerator } from './generator/google-question-generator';
import { OpenAiQuestionGenerator } from './generator/openai-question-generator';
import {
  type GeneratedQuestion,
  GenerationError,
  type GenerationSpec,
  QuestionGenerator,
} from './generator/question-generator';

/**
 * A long set from a reasoning model can take minutes. Just under five is the longest one
 * request can last anyway: Node's `fetch` gives up on a server that has sent nothing by then.
 * The total leaves room for a second slow request and the waits between tries.
 */
const LIMITS: AiCallLimits = { requestMs: 290_000, totalMs: 12 * 60_000 };

function generatorFor(ai: AiSettings, timeoutMs: number): QuestionGenerator {
  switch (ai.provider) {
    case 'google':
      return new GoogleQuestionGenerator(ai, timeoutMs);
    case 'anthropic':
      return new ClaudeQuestionGenerator(ai, timeoutMs);
    case 'openai':
    case 'azure-openai':
      return new OpenAiQuestionGenerator(ai, timeoutMs);
    case 'fake':
      return new FakeQuestionGenerator();
  }
}

/**
 * Writes questions with whichever provider is in force when it is asked: the super admin's
 * saved choice, or the environment settings. Every provider gets the same prompt and returns
 * the same shape, so the rest of the service never knows which one ran.
 */
export class ConfiguredQuestionGenerator extends QuestionGenerator {
  constructor(
    private readonly provider: AiProviderService,
    private readonly caller: AiCaller,
  ) {
    super();
  }

  async generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    try {
      const current = await this.provider.current();
      return await this.caller.run(current, LIMITS, (ai, timeoutMs) =>
        generatorFor(ai, timeoutMs).generate(spec),
      );
    } catch (err) {
      // Final on purpose: the tries were made here, and the queue's would multiply them.
      if (err instanceof AiBusyError) throw new GenerationError(AI_BUSY_MESSAGE, false);
      if (err instanceof AiSettingsError) throw new GenerationError(err.message, false);
      throw err;
    }
  }
}

export const questionGeneratorProvider: Provider = {
  provide: QuestionGenerator,
  inject: [AiProviderService, AiCaller],
  useFactory: (provider: AiProviderService, caller: AiCaller): QuestionGenerator =>
    new ConfiguredQuestionGenerator(provider, caller),
};
