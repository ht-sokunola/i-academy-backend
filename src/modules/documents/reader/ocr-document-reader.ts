import { READABLE_TYPES } from '../documents.constants';
import {
  DOCUMENT_LABELS,
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
  type DocumentToRead,
  normaliseLabel,
  readDate,
  readText,
  SIGNED_FORMS,
} from './document-reader';

export interface OcrSettings {
  /** Base address of the service, for example `https://ocr.example.com/v1/ocr`. */
  url: string;
  apiKey: string;
}

/** Its functions are slow on scans of several pages. */
const TIMEOUT_MS = 120_000;
const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504]);
/** At or below this the service did not really recognise the document. */
const MIN_LABEL_CONFIDENCE = 0.3;
/** A passport whose machine-readable lines do not add up: low enough that a person looks. */
const DOUBTFUL = 0.5;

/** The identity documents the service can read, by its name and by ours. */
const ID_LABELS: Record<string, string> = {
  NIN: 'national_id',
  PASSPORT: 'passport',
  DRIVERS_LICENSE: 'drivers_licence',
  VOTERS_CARD: 'voters_card',
};
const IDS = new Set(Object.values(ID_LABELS));

const SIGNATURE_CUES = ['Signature', 'Signed by', 'Witness', 'For and on behalf of'];

const DETAIL_FIELDS = [
  { name: 'full_name', description: 'The name of the person the document is about' },
  { name: 'document_number', description: 'The certificate or registration number printed on it' },
  { name: 'issuing_body', description: 'The organisation that issued the document' },
  { name: 'issue_date', description: 'The date of issue, as YYYY-MM-DD' },
  { name: 'expiry_date', description: 'The expiry date, as YYYY-MM-DD' },
].map((field) => ({ ...field, type: 'string', required: false }));

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};

/**
 * Reads documents with the OCR service, and nothing else: no document goes to the AI provider
 * that writes questions. The service says what the document is, then one more function reads
 * it: the identity check for an ID, otherwise the printed details, and the signature check for
 * a form that has to be signed. The person's name and the file's own name are never sent.
 */
export class OcrDocumentReader extends DocumentReader {
  readonly name = 'ocr';

  constructor(private readonly settings: OcrSettings) {
    super();
  }

  async read(document: DocumentToRead): Promise<DocumentReading> {
    if (!this.settings.url || !this.settings.apiKey) {
      throw new DocumentReadError('The OCR service is not set up.', false);
    }
    const expected = normaliseLabel(document.expectedType);
    const { type, confidence } = await this.classify(document, expected);

    if ((type && IDS.has(type)) || (expected && IDS.has(expected))) {
      return this.readId(document, type, confidence);
    }
    const mustBeSigned = [type, expected].some((label) => label && SIGNED_FORMS.has(label));
    const [details, signed] = await Promise.all([
      this.details(document),
      mustBeSigned ? this.signed(document) : null,
    ]);
    const reading = {
      fullName: readText(details.full_name),
      dateOfBirth: null,
      documentNumber: readText(details.document_number),
      issuingBody: readText(details.issuing_body),
      issueDate: readDate(details.issue_date),
      expiryDate: readDate(details.expiry_date),
    };
    return {
      ...reading,
      documentType: type,
      confidence,
      legible: Boolean(type) || Object.values(reading).some(Boolean),
      signed,
    };
  }

  private async classify(
    document: DocumentToRead,
    expected: string | null,
  ): Promise<{ type: string | null; confidence: number }> {
    const candidateLabels = DOCUMENT_LABELS.filter((label) => label !== 'other') as string[];
    if (expected && !candidateLabels.includes(expected)) candidateLabels.unshift(expected);
    const result = await this.call('DOCUMENT_CLASSIFICATION', document, {
      candidateLabels,
      allowUnknown: true,
      minConfidence: MIN_LABEL_CONFIDENCE,
      fullDocument: false,
    });
    if (typeof result.label !== 'string' || typeof result.confidence !== 'number') {
      throw unreadable();
    }
    const confidence = Math.round(Math.min(1, Math.max(0, result.confidence)) * 100) / 100;
    const label = normaliseLabel(result.label);
    const known = label && candidateLabels.includes(label) && confidence > MIN_LABEL_CONFIDENCE;
    return { type: known ? label : null, confidence };
  }

  private async readId(
    document: DocumentToRead,
    type: string | null,
    confidence: number,
  ): Promise<DocumentReading> {
    const result = await this.call('ID_VERIFICATION', document, { documentType: 'AUTO' });
    if (typeof result.fields !== 'object' || result.fields === null) throw unreadable();
    const fields = record(result.fields);
    const reading = {
      fullName: readText(fields.fullName),
      dateOfBirth: readDate(fields.dateOfBirth),
      documentNumber: readText(fields.documentNumber),
      issuingBody: readText(fields.issuingAuthority),
      issueDate: readDate(fields.issueDate),
      expiryDate: readDate(fields.expiryDate),
    };
    return {
      ...reading,
      // What it is comes from the classifier, which can also say "not an ID at all".
      documentType: type ?? ID_LABELS[String(result.documentType)] ?? null,
      confidence:
        record(result.checks).mrzValid === false ? Math.min(confidence, DOUBTFUL) : confidence,
      legible: Object.values(reading).some(Boolean),
      signed: null,
    };
  }

  /** The printed details. Without them a person checks the document, so a refusal is not fatal. */
  private async details(document: DocumentToRead): Promise<Json> {
    try {
      return await this.call('FORM_DATA_EXTRACTION', document, { fields: DETAIL_FIELDS });
    } catch (err) {
      if (err instanceof DocumentReadError && !err.retryable) return {};
      throw err;
    }
  }

  /** True when every signature block is signed, null when none was found. */
  private async signed(document: DocumentToRead): Promise<boolean | null> {
    const result = await this.call('SIGNING', document, {
      geometryOnly: false,
      signatureCues: SIGNATURE_CUES,
    });
    if (result.fullyExecuted === true) return true;
    const blocks = Array.isArray(result.blocks) ? result.blocks.map(record) : [];
    return blocks.length ? blocks.every((block) => block.signed === true) : null;
  }

  /** One function of the service. Errors never carry the document or the service's reply. */
  private async call(fn: string, document: DocumentToRead, args: Json): Promise<Json> {
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(document.bytes)], { type: document.contentType }),
      `document.${READABLE_TYPES[document.contentType]}`,
    );
    form.append('args', JSON.stringify(args));

    let response: Response;
    let body: Json;
    try {
      response = await fetch(`${this.settings.url.replace(/\/+$/, '')}/${fn}`, {
        method: 'POST',
        headers: { 'X-API-Key': this.settings.apiKey, Accept: 'application/json' },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = record(await response.json().catch(() => null));
    } catch {
      throw new DocumentReadError('The OCR service could not be reached.', true);
    }
    if (response.status === 401 || response.status === 403) {
      throw new DocumentReadError('The OCR service refused the key or the request.', false);
    }
    if (!response.ok || body.error) {
      const said = record(body.error).retryable;
      const retryable = typeof said === 'boolean' ? said : TRANSIENT.has(response.status);
      throw new DocumentReadError(
        retryable ? 'The OCR service is unavailable.' : 'The OCR service could not read this file.',
        retryable,
      );
    }
    if (typeof body.result !== 'object' || body.result === null) throw unreadable();
    return record(body.result);
  }
}

const unreadable = () => new DocumentReadError('The OCR service sent an unreadable reply.', true);
