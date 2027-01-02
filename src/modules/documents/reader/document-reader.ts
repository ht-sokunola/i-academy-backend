import type { ReadableType } from '../documents.constants';

/** The file handed to a reader. */
export interface DocumentToRead {
  bytes: Buffer;
  contentType: ReadableType;
  fileName: string;
  /** What the person was asked to upload, such as `code_of_conduct`; null when not known. */
  expectedType: string | null;
}

/** What a reader found on a document. Dates are `YYYY-MM-DD`. Anything not found is null. */
export interface DocumentReading {
  /** A lower-case label such as `passport` or `code_of_conduct`; null when it cannot tell. */
  documentType: string | null;
  /** How sure the reader is of the type and the fields together, from 0 to 1. */
  confidence: number;
  /** False when the file is too blurred, dark or cut off to read. */
  legible: boolean;
  /** Whether a handwritten or drawn signature is present; null when it cannot tell. */
  signed: boolean | null;
  fullName: string | null;
  dateOfBirth: string | null;
  /** The ID, passport, certificate or registration number printed on the document. */
  documentNumber: string | null;
  issuingBody: string | null;
  issueDate: string | null;
  expiryDate: string | null;
}

/**
 * A reader failed. `retryable` tells the worker whether trying again can help (a timeout, a
 * rate limit) or cannot (a bad key, a file the provider refuses). The message never carries
 * anything from the document or the provider's reply.
 */
export class DocumentReadError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'DocumentReadError';
  }
}

/**
 * Reads an uploaded document. One interface, so tests and local runs can do without the OCR
 * service.
 */
export abstract class DocumentReader {
  /** A short name for the engine, kept with each result: `ocr`, `fake`. */
  abstract readonly name: string;
  abstract read(document: DocumentToRead): Promise<DocumentReading>;
}

/** Labels the reader is steered towards. A document that fits none is `other`. */
export const DOCUMENT_LABELS = [
  'letter_of_recommendation',
  'code_of_conduct',
  'photo_media_consent',
  'disclaimer_indemnity',
  'national_id',
  'passport',
  'drivers_licence',
  'voters_card',
  'birth_certificate',
  'degree_certificate',
  'academic_transcript',
  'nysc_certificate',
  'professional_certificate',
  'curriculum_vitae',
  'passport_photograph',
  'other',
] as const;

/** Onboarding forms that mean nothing unsigned. */
export const SIGNED_FORMS: ReadonlySet<string> = new Set([
  'letter_of_recommendation',
  'code_of_conduct',
  'photo_media_consent',
  'disclaimer_indemnity',
]);

/** `Passport Photo` and `passport-photo` are the same label as `passport_photo`. */
export function normaliseLabel(value: string | null | undefined): string | null {
  const label = (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100);
  return label || null;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in `YYYY-MM-DD`, or null. */
export function readDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = DATE.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real && year >= 1900 && year <= 2200 ? match[0] : null;
}

const MAX_FIELD_LENGTH = 200;

export function readText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_LENGTH);
  return trimmed || null;
}
