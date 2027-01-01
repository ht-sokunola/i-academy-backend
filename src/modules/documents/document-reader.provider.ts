import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import type { AssessmentConfig } from '../../config';
import {
  AI_BUSY_MESSAGE,
  AiBusyError,
  type AiCallLimits,
  AiCaller,
} from '../ai-provider/ai-caller';
import { AiProviderService, AiSettingsError } from '../ai-provider/ai-provider.service';
import type { AiSettings } from '../ai-provider/ai-provider.types';
import { ClaudeDocumentReader } from './reader/claude-document-reader';
import {
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
  type DocumentToRead,
} from './reader/document-reader';
import { FakeDocumentReader } from './reader/fake-document-reader';
import { GoogleDocumentReader } from './reader/google-document-reader';
import { OpenAiDocumentReader } from './reader/openai-document-reader';

/** One document is a short request. The total covers every try and the waits between them. */
const LIMITS: AiCallLimits = { requestMs: 3 * 60_000, totalMs: 7 * 60_000 };

function readerFor(ai: AiSettings, timeoutMs: number): DocumentReader {
  switch (ai.provider) {
    case 'google':
      return new GoogleDocumentReader(ai, timeoutMs);
    case 'anthropic':
      return new ClaudeDocumentReader(ai, timeoutMs);
    case 'openai':
    case 'azure-openai':
      return new OpenAiDocumentReader(ai, timeoutMs);
    case 'fake':
      return new FakeDocumentReader();
  }
}

/** Where the current job keeps the name of the reader it used. */
const READER_NAME = 'documentReaderName';

/**
 * Reads documents with the AI provider in force when it is asked, as questions are written
 * (decision 21). `fake` comes only from the environment, which refuses it in production.
 * Another engine, such as Textract, is one more class behind `DocumentReader` and one more
 * case above.
 */
export class ConfiguredDocumentReader extends DocumentReader {
  constructor(
    private readonly provider: AiProviderService,
    private readonly caller: AiCaller,
    private readonly cls: ClsService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  /**
   * The provider that did the current job's reading, which is stored with the result. Kept per
   * job, because two jobs run side by side and the provider can change between them.
   */
  get name(): string {
    const used = this.cls.isActive() ? this.cls.get<string | undefined>(READER_NAME) : undefined;
    return used ?? this.config.getOrThrow<AssessmentConfig>('assessment').ai.provider;
  }

  async read(document: DocumentToRead): Promise<DocumentReading> {
    try {
      const current = await this.provider.current();
      if (this.cls.isActive()) this.cls.set(READER_NAME, current.provider);
      return await this.caller.run(current, LIMITS, (ai, timeoutMs) =>
        readerFor(ai, timeoutMs).read(document),
      );
    } catch (err) {
      // Final on purpose: the tries were made here, and the queue's would multiply them.
      if (err instanceof AiBusyError) throw new DocumentReadError(AI_BUSY_MESSAGE, false);
      if (err instanceof AiSettingsError) throw new DocumentReadError(err.message, false);
      throw err;
    }
  }
}

export const documentReaderProvider: Provider = {
  provide: DocumentReader,
  inject: [AiProviderService, AiCaller, ClsService, ConfigService],
  useFactory: (
    provider: AiProviderService,
    caller: AiCaller,
    cls: ClsService,
    config: ConfigService,
  ): DocumentReader => new ConfiguredDocumentReader(provider, caller, cls, config),
};
