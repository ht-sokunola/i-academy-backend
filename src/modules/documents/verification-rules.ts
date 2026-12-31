import type { Outcome } from './documents.constants';
import { type DocumentReading, normaliseLabel } from './reader/document-reader';

/** The person the document should belong to, from their application or profile. */
export interface Subject {
  firstName: string;
  lastName: string;
  /** `YYYY-MM-DD`, when the portal holds one. */
  dateOfBirth: string | null;
}

/** Why a document was not verified. Messages never quote a value read from the document. */
export interface Reason {
  code: string;
  message: string;
}

export interface Assessment {
  outcome: Outcome;
  reasons: Reason[];
  typeMismatch: boolean;
}

/** Below this the reader's own doubt is enough to ask for a person. */
export const MIN_CONFIDENCE = 0.7;

/** Onboarding forms that mean nothing unsigned. */
const SIGNED_FORMS = new Set([
  'letter_of_recommendation',
  'code_of_conduct',
  'photo_media_consent',
  'disclaimer_indemnity',
]);

/** Lower-case words of a name without accents or punctuation; single letters are dropped. */
export function nameTokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((token) => token.length > 1);
}

/**
 * Compares what was read with the person's record. Anything that fails outright (another
 * person's name, an expired document, the wrong kind of document) is `rejected`; anything the
 * rules cannot settle is `needs_review`; only a document with nothing against it is
 * `verified`. An admin's decision overrides whatever comes out of here.
 */
export function assess(
  reading: DocumentReading,
  subject: Subject,
  expectedType: string | null,
  today: string,
): Assessment {
  const rejected: Reason[] = [];
  const review: Reason[] = [];

  if (!reading.legible) {
    review.push({ code: 'illegible', message: 'The document is too unclear to read.' });
  }
  if (reading.confidence < MIN_CONFIDENCE) {
    review.push({ code: 'low_confidence', message: 'The reader was not sure of what it read.' });
  }

  const expected = normaliseLabel(expectedType);
  const typeMismatch = Boolean(
    expected && reading.documentType && reading.documentType !== expected,
  );
  if (typeMismatch) {
    rejected.push({
      code: 'type_mismatch',
      message: 'This is not the kind of document that was asked for.',
    });
  } else if (expected && !reading.documentType) {
    review.push({ code: 'type_unknown', message: 'The kind of document could not be told.' });
  }

  const onRecord = nameTokens(`${subject.firstName} ${subject.lastName}`);
  if (!reading.fullName) {
    review.push({ code: 'name_not_found', message: 'No name was found on the document.' });
  } else if (!onRecord.length) {
    review.push({ code: 'record_name_missing', message: 'There is no name on record to compare.' });
  } else {
    const onDocument = new Set(nameTokens(reading.fullName));
    const matched = onRecord.filter((token) => onDocument.has(token)).length;
    if (matched === 0) {
      rejected.push({
        code: 'name_mismatch',
        message: 'The name on the document does not match the name on record.',
      });
    } else if (matched < onRecord.length) {
      review.push({
        code: 'name_partial',
        message: 'Only part of the name on record appears on the document.',
      });
    }
  }

  if (reading.dateOfBirth && subject.dateOfBirth && reading.dateOfBirth !== subject.dateOfBirth) {
    review.push({
      code: 'date_of_birth_mismatch',
      message: 'The date of birth on the document differs from the one on record.',
    });
  }
  // ISO dates compare as text.
  if (reading.expiryDate && reading.expiryDate < today) {
    rejected.push({ code: 'expired', message: 'The document has expired.' });
  }
  if (reading.issueDate && reading.issueDate > today) {
    review.push({ code: 'issue_date_in_future', message: 'The issue date is in the future.' });
  }
  if (reading.signed === false && expected && SIGNED_FORMS.has(expected)) {
    review.push({ code: 'not_signed', message: 'No signature was found on the form.' });
  }

  return {
    outcome: rejected.length ? 'rejected' : review.length ? 'needs_review' : 'verified',
    reasons: [...rejected, ...review],
    typeMismatch,
  };
}
