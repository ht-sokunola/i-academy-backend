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

interface ResponsesReply {
  model?: string;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: {
    type?: string;
    content?: { type?: string; text?: string; refusal?: string }[];
  }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

/**
 * Reads a document through the Responses API, which is where both OpenAI and Azure OpenAI
 * document file input: a PDF goes as an `input_file` data URL and an image as an
 * `input_image` data URL, and the answer is JSON held to a strict schema. The question
 * generator's Chat Completions route is not used here because Azure does not take PDFs on it.
 * `store: false` keeps the provider from holding the request for thirty days.
 * https://developers.openai.com/api/docs/guides/file-inputs
 * https://developers.openai.com/api/docs/guides/images-vision
 * https://developers.openai.com/api/docs/guides/structured-outputs
 * https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses
 */
@Injectable()
export class OpenAiDocumentReader extends DocumentReader {
  readonly name: string;
  private readonly logger = new Logger(OpenAiDocumentReader.name);
  private readonly url: string;
  private readonly headers: Record<string, string>;
  /** On Azure the model is named by its deployment. */
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    const { provider, apiKey, model, azure } = config.getOrThrow<AssessmentConfig>('assessment').ai;
    this.name = provider;
    if (provider === 'azure-openai') {
      this.url = `${azure.endpoint.replace(/\/+$/, '')}/openai/v1/responses`;
      this.headers = { 'api-key': apiKey };
      this.model = azure.deployment;
    } else {
      this.url = 'https://api.openai.com/v1/responses';
      this.headers = { Authorization: `Bearer ${apiKey}` };
      this.model = model;
    }
  }

  async read(document: DocumentToRead): Promise<DocumentReading> {
    const dataUrl = `data:${document.contentType};base64,${document.bytes.toString('base64')}`;
    const file =
      document.contentType === 'application/pdf'
        ? // A fixed name: the real one can carry the person's name and adds nothing.
          { type: 'input_file', filename: 'document.pdf', file_data: dataUrl }
        : { type: 'input_image', image_url: dataUrl };

    const reply = (await postToReader(this.url, this.headers, {
      model: this.model,
      store: false,
      instructions: SYSTEM,
      input: [
        { role: 'user', content: [file, { type: 'input_text', text: userPrompt(document) }] },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'document_reading',
          strict: true,
          schema: READING_SCHEMA,
        },
      },
    })) as ResponsesReply;

    // Counts only: the reply itself is personal data and is never logged.
    this.logger.log(
      {
        model: reply.model,
        status: reply.status,
        inputTokens: reply.usage?.input_tokens,
        outputTokens: reply.usage?.output_tokens,
      },
      'Document read finished',
    );

    const parts = (reply.output ?? [])
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? []);
    if (
      parts.some((part) => part.type === 'refusal') ||
      reply.incomplete_details?.reason === 'content_filter'
    ) {
      throw new DocumentReadError('The model declined to read this document.', false);
    }
    if (reply.incomplete_details?.reason === 'max_output_tokens') {
      throw new DocumentReadError('The reading did not fit in one response.', false);
    }
    const text = parts
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text ?? '')
      .join('');
    if (reply.status !== 'completed' || !text) {
      throw new DocumentReadError(`No usable output (${String(reply.status)}).`, true);
    }
    return parseReading(text);
  }
}
