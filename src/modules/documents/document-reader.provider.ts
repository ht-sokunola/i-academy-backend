import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../config';
import { ClaudeDocumentReader } from './reader/claude-document-reader';
import { DocumentReader } from './reader/document-reader';
import { FakeDocumentReader } from './reader/fake-document-reader';
import { GoogleDocumentReader } from './reader/google-document-reader';
import { OpenAiDocumentReader } from './reader/openai-document-reader';

/**
 * `AI_PROVIDER` picks who reads documents, as it picks who writes questions (decision 21).
 * `fake` is refused in production by the environment check. Another engine, such as Textract,
 * is one more class behind `DocumentReader` and one more case here.
 */
export const documentReaderProvider: Provider = {
  provide: DocumentReader,
  inject: [ConfigService],
  useFactory: (config: ConfigService): DocumentReader => {
    switch (config.getOrThrow<AssessmentConfig>('assessment').ai.provider) {
      case 'google':
        return new GoogleDocumentReader(config);
      case 'anthropic':
        return new ClaudeDocumentReader(config);
      case 'openai':
      case 'azure-openai':
        return new OpenAiDocumentReader(config);
      case 'fake':
        return new FakeDocumentReader();
    }
  },
};
