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

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

interface GeminiReply {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  modelVersion?: string;
}

/** Writes questions with Google's Gemini API, asking for JSON that matches our schema. */
@Injectable()
export class GoogleQuestionGenerator extends QuestionGenerator {
  private readonly logger = new Logger(GoogleQuestionGenerator.name);
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    const { apiKey, model } = config.getOrThrow<AssessmentConfig>('assessment').ai;
    this.apiKey = apiKey;
    this.model = model;
  }

  async generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    const reply = (await postJson(
      `${BASE_URL}/models/${encodeURIComponent(this.model)}:generateContent`,
      // The key goes in a header, never the URL, so it cannot end up in a log line.
      { 'x-goog-api-key': this.apiKey },
      {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt(spec) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: OUTPUT_SCHEMA,
        },
      },
    )) as GeminiReply;

    const candidate = reply.candidates?.[0];
    this.logger.log(
      {
        model: reply.modelVersion ?? this.model,
        finishReason: candidate?.finishReason,
        inputTokens: reply.usageMetadata?.promptTokenCount,
        outputTokens: reply.usageMetadata?.candidatesTokenCount,
      },
      'Question generation finished',
    );

    if (reply.promptFeedback?.blockReason) {
      throw new GenerationError('The model declined to write these questions.', false);
    }
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new GenerationError('The questions did not fit in one response.', false);
    }
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (candidate?.finishReason !== 'STOP' || !text) {
      throw new GenerationError(`No usable output (${String(candidate?.finishReason)}).`, true);
    }
    return checkQuestions(readQuestions(text), spec);
  }
}
