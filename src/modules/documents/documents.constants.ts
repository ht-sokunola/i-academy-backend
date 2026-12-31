export const DOCUMENTS_QUEUE = 'documents';
/** Reads one document and checks it against the person's record. */
export const JOB_READ_DOCUMENT = 'read-document';
/** Re-queues requests that never reached the queue and picks up documents marked for a check. */
export const JOB_DOCUMENT_SWEEP = 'document-sweep';

export const READ_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 15_000 },
} as const;

/**
 * What may be sent to the reader. Every provider takes PDFs, PNG, JPEG and WebP; none of them
 * is sent an Office file or a GIF.
 */
export const READABLE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
export type ReadableType = 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';

/**
 * The largest file sent to the reader: the upload limit (5 MB). As base64 that is under 7 MB,
 * inside every provider's limit for one inline image or PDF.
 */
export const MAX_READ_BYTES = 5 * 1024 * 1024;

/** What the rules, or an admin, can conclude about a document. */
export const OUTCOMES = ['verified', 'needs_review', 'rejected'] as const;
export type Outcome = (typeof OUTCOMES)[number];
