import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { Logger } from '@nestjs/common';
import type { AiSettings } from '../../ai-provider/ai-provider.types';
import { anthropicBusy } from '../../ai-provider/anthropic-errors';
import {
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
  type DocumentToRead,
  READING_SCHEMA,
  SYSTEM,
  toReading,
  userPrompt,
} from './document-reader';

/**
 * Reads a document with Claude: a PDF goes as a `document` block and an image as an `image`
 * block, both base64, before the question, and the answer is JSON held to our schema.
 * https://platform.claude.com/docs/en/build-with-claude/pdf-support
 * https://platform.claude.com/docs/en/build-with-claude/vision
 * https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 */
export class ClaudeDocumentReader extends DocumentReader {
  readonly name = 'anthropic';
  private readonly logger = new Logger(ClaudeDocumentReader.name);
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

  async read(document: DocumentToRead): Promise<DocumentReading> {
    const data = document.bytes.toString('base64');
    const file =
      document.contentType === 'application/pdf'
        ? ({
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data },
          } as const)
        : ({
            type: 'image',
            source: { type: 'base64', media_type: document.contentType, data },
          } as const);

    let response;
    try {
      response = await this.client.beta.messages.parse(
        {
          model: this.model,
          max_tokens: 4_000,
          output_config: { format: betaJSONSchemaOutputFormat(READING_SCHEMA) },
          system: SYSTEM,
          messages: [
            { role: 'user', content: [file, { type: 'text', text: userPrompt(document) }] },
          ],
        },
        { timeout: this.timeoutMs },
      );
    } catch (err) {
      throw toReadError(err);
    }

    // Counts only: the reply itself is personal data and is never logged.
    this.logger.log(
      {
        model: response.model,
        stopReason: response.stop_reason,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
      'Document read finished',
    );

    if (response.stop_reason === 'refusal') {
      throw new DocumentReadError('The model declined to read this document.', false);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new DocumentReadError('The reading did not fit in one response.', false);
    }
    if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
      throw new DocumentReadError(`No usable output (${String(response.stop_reason)}).`, true);
    }
    return toReading(response.parsed_output);
  }
}

function toReadError(err: unknown): Error {
  if (err instanceof DocumentReadError) return err;
  const busy = anthropicBusy(err);
  if (busy) return busy;
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError ||
    err instanceof Anthropic.BadRequestError ||
    err instanceof Anthropic.NotFoundError
  ) {
    // The status only: the provider's message can quote the request.
    return new DocumentReadError(
      `The document reader rejected the request (${err.status}).`,
      false,
    );
  }
  if (err instanceof Anthropic.APIError) {
    return new DocumentReadError(`The document reader failed (${String(err.status)}).`, true);
  }
  // `parse()` throws a plain error when the JSON was cut short.
  return new DocumentReadError('The document reader sent an unreadable reply.', true);
}
