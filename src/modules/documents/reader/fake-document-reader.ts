import { Injectable } from '@nestjs/common';
import {
  DocumentReader,
  type DocumentReading,
  type DocumentToRead,
  normaliseLabel,
} from './document-reader';

/**
 * A canned reading, so tests and local runs need no API key. It agrees with the type that was
 * asked for and finds no name, number or date, so the rules always send its result to a
 * person: nothing the fake "read" can ever come out verified.
 */
@Injectable()
export class FakeDocumentReader extends DocumentReader {
  readonly name = 'fake';

  read(document: DocumentToRead): Promise<DocumentReading> {
    return Promise.resolve({
      documentType: normaliseLabel(document.expectedType),
      confidence: 0.9,
      legible: true,
      signed: null,
      fullName: null,
      dateOfBirth: null,
      documentNumber: null,
      issuingBody: null,
      issueDate: null,
      expiryDate: null,
    });
  }
}
