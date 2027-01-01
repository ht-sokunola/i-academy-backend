import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { Logger } from '@nestjs/common';
import type { AiSettings } from '../../ai-provider/ai-provider.types';
import { anthropicBusy } from '../../ai-provider/anthropic-errors';
import { OUTPUT_SCHEMA, SYSTEM, userPrompt } from './prompt';
import {
  checkQuestions,
  type GeneratedQuestion,
  GenerationError,
  type GenerationSpec,
  QuestionGenerator,
} from './question-generator';

export class ClaudeQuestionGenerator extends QuestionGenerator {
  private readonly logger = new Logger(ClaudeQuestionGenerator.name);
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(
    { apiKey, model }: Pick<AiSettings, 'apiKey' | 'model'>,
    private readonly timeoutMs: number,
  ) {
    super();
    // `AiCaller` does the retrying, so the SDK's own would only multiply it.
    this.client = new Anthropic({ apiKey, maxRetries: 0 });
    this.model = model;
  }

  async generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    let response;
    try {
      response = await this.client.beta.messages.parse(
        {
          model: this.model,
          // About twice the largest expected set, so the schema-constrained output is never cut.
          max_tokens: 32_000,
          // If the model declines for policy reasons the API retries on its default fallback.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: 'medium', format: betaJSONSchemaOutputFormat(OUTPUT_SCHEMA) },
          system: SYSTEM,
          messages: [{ role: 'user', content: userPrompt(spec) }],
        },
        { timeout: this.timeoutMs },
      );
    } catch (err) {
      throw toGenerationError(err);
    }

    this.logger.log(
      {
        model: response.model,
        stopReason: response.stop_reason,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
      'Question generation finished',
    );

    if (response.stop_reason === 'refusal') {
      throw new GenerationError('The model declined to write these questions.', false);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new GenerationError('The questions did not fit in one response.', false);
    }
    if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
      // Includes `schema_enforcement_failed`: the output is unusable, but a resend can succeed.
      throw new GenerationError(`No usable output (${String(response.stop_reason)}).`, true);
    }
    return checkQuestions(response.parsed_output.questions, spec);
  }
}

function toGenerationError(err: unknown): Error {
  if (err instanceof GenerationError) return err;
  const busy = anthropicBusy(err);
  if (busy) return busy;
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError ||
    err instanceof Anthropic.BadRequestError ||
    err instanceof Anthropic.NotFoundError
  ) {
    return new GenerationError(`The question service rejected the request (${err.status}).`, false);
  }
  if (err instanceof Anthropic.APIError) {
    return new GenerationError(`The question service failed (${String(err.status)}).`, true);
  }
  // `parse()` throws a plain error when the JSON was cut short.
  return new GenerationError('The generated questions could not be read.', true);
}
