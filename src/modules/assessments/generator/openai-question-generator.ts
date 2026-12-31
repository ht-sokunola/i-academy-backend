import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../../config';
import { postJson } from './http';
import { OUTPUT_SCHEMA, readQuestions, SYSTEM, userPrompt } from './prompt';
import {
  checkQuestions,
  type GeneratedQuestion,
  GenerationError,
  type GenerationSpec,
  QuestionGenerator,
} from './question-generator';

interface ChatReply {
  model?: string;
  choices?: {
    finish_reason?: string;
    message?: { content?: string | null; refusal?: string | null };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Writes questions through the Chat Completions API with a strict JSON schema. The same
 * request serves OpenAI and Azure OpenAI; they differ only in the address and the key header.
 */
@Injectable()
export class OpenAiQuestionGenerator extends QuestionGenerator {
  private readonly logger = new Logger(OpenAiQuestionGenerator.name);
  private readonly url: string;
  private readonly headers: Record<string, string>;
  /** Azure names the model by deployment in the address, so the body carries none. */
  private readonly model: string | undefined;

  constructor(config: ConfigService) {
    super();
    const { provider, apiKey, model, azure } = config.getOrThrow<AssessmentConfig>('assessment').ai;
    if (provider === 'azure-openai') {
      const endpoint = azure.endpoint.replace(/\/+$/, '');
      this.url = `${endpoint}/openai/deployments/${encodeURIComponent(azure.deployment)}/chat/completions?api-version=${encodeURIComponent(azure.apiVersion)}`;
      this.headers = { 'api-key': apiKey };
      this.model = undefined;
    } else {
      this.url = 'https://api.openai.com/v1/chat/completions';
      this.headers = { Authorization: `Bearer ${apiKey}` };
      this.model = model;
    }
  }

  async generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    const reply = (await postJson(this.url, this.headers, {
      ...(this.model ? { model: this.model } : {}),
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: userPrompt(spec) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'assessment_questions', strict: true, schema: OUTPUT_SCHEMA },
      },
    })) as ChatReply;

    const choice = reply.choices?.[0];
    this.logger.log(
      {
        model: reply.model,
        finishReason: choice?.finish_reason,
        inputTokens: reply.usage?.prompt_tokens,
        outputTokens: reply.usage?.completion_tokens,
      },
      'Question generation finished',
    );

    if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') {
      throw new GenerationError('The model declined to write these questions.', false);
    }
    if (choice?.finish_reason === 'length') {
      throw new GenerationError('The questions did not fit in one response.', false);
    }
    const text = choice?.message?.content;
    if (choice?.finish_reason !== 'stop' || !text) {
      throw new GenerationError(`No usable output (${String(choice?.finish_reason)}).`, true);
    }
    return checkQuestions(readQuestions(text), spec);
  }
}
