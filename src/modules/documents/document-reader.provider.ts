import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DocumentsConfig } from '../../config';
import { DocumentReader } from './reader/document-reader';
import { FakeDocumentReader } from './reader/fake-document-reader';
import { OcrDocumentReader } from './reader/ocr-document-reader';

/** The OCR service reads every document; `fake` is for tests and local runs (decision 72). */
export const documentReaderProvider: Provider = {
  provide: DocumentReader,
  inject: [ConfigService],
  useFactory: (config: ConfigService): DocumentReader => {
    const { reader, ocr } = config.getOrThrow<DocumentsConfig>('documents');
    return reader === 'fake' ? new FakeDocumentReader() : new OcrDocumentReader(ocr);
  },
};
