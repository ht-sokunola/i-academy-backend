import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../../config';
import {
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
  type DocumentToRead,
  parseReading,
  READING_SCHEMA,
  SYSTEM,
  userPrompt,
} from './document-reader';
import { postToReader } from './http';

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

/**
 * Reads a document with Google's Gemini API: the file goes inline as base64 (`inline_data`)
 * before the question, and the answer is JSON held to our schema.
 * https://ai.google.dev/gemini-api/docs/generate-content/document-processing (PDF, up to 50 MB)
 * https://ai.google.dev/gemini-api/docs/image-understanding (PNG, JPEG, WebP; 20 MB a request)
 * https://ai.google.dev/gemini-api/docs/structured-output (`responseFormat.text.schema`)
 */
@Injectable()
export class GoogleDocumentReader extends DocumentReader {
  readonly name = 'google';
  private readonly logger = new Logger(GoogleDocumentReader.name);
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    const { apiKey, model } = config.getOrThrow<AssessmentConfig>('assessment').ai;
    this.apiKey = apiKey;
    this.model = model;
  }

  async read(document: DocumentToRead): Promise<DocumentReading> {
    const reply = (await postToReader(
      `${BASE_URL}/models/${encodeURIComponent(this.model)}:generateContent`,
      // The key goes in a header, never the URL, so it cannot end up in a log line.
      { 'x-goog-api-key': this.apiKey },
      {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: 'user',
            parts: [
              {
                inline_data: {
                  mime_type: document.contentType,
                  data: document.bytes.toString('base64'),
                },
              },
              { text: userPrompt(document) },
            ],
          },
        ],
        generationConfig: {
          responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: READING_SCHEMA } },
        },
      },
    )) as GeminiReply;

    const candidate = reply.candidates?.[0];
    // Counts only: the reply itself is personal data and is never logged.
    this.logger.log(
      {
        model: reply.modelVersion ?? this.model,
        finishReason: candidate?.finishReason,
        inputTokens: reply.usageMetadata?.promptTokenCount,
        outputTokens: reply.usageMetadata?.candidatesTokenCount,
      },
      'Document read finished',
    );

    if (reply.promptFeedback?.blockReason) {
      throw new DocumentReadError('The model declined to read this document.', false);
    }
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new DocumentReadError('The reading did not fit in one response.', false);
    }
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (candidate?.finishReason !== 'STOP' || !text) {
      throw new DocumentReadError(`No usable output (${String(candidate?.finishReason)}).`, true);
    }
    return parseReading(text);
  }
}
