/**
 * The documents a student must have approved before they can be enrolled (decision 45).
 *
 * The applicant's form in the portal shows the same list with its templates
 * (`ONBOARDING_DOCUMENT_TEMPLATES` in `config/documents.ts`). A document added to one must be
 * added to the other: this list is what enrolment is held to.
 */
export interface OnboardingDocumentKind {
  type: string;
  label: string;
  /** Asked for only on tracks whose name contains this. */
  onTrack?: string;
  /** A word that names the document in files stored before kinds were recorded. */
  hint: string;
}

const KINDS: readonly OnboardingDocumentKind[] = [
  { type: 'letter_of_recommendation', label: 'Letter of recommendation', hint: 'recommendation' },
  { type: 'code_of_conduct', label: 'Code of conduct form', hint: 'conduct' },
  { type: 'photo_media_consent', label: 'Photo/media consent form', hint: 'consent' },
  {
    type: 'disclaimer_indemnity',
    label: 'Disclaimer/indemnity form',
    hint: 'indemnity',
    onTrack: 'Security+',
  },
];

interface StoredDocument {
  fileName: string;
  reviewStatus: string | null;
  ocrMetadata: unknown;
}

export interface EnrolmentCheck {
  ready: boolean;
  required: { type: string; label: string }[];
  /** Required, with no file at all that is approved, waiting or rejected. */
  missing: { type: string; label: string }[];
  pendingReview: number;
  rejected: number;
}

const normal = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_');

function isKind(doc: StoredDocument, kind: OnboardingDocumentKind): boolean {
  const expected = (doc.ocrMetadata as { expectedType?: unknown } | null)?.expectedType;
  if (typeof expected === 'string' && expected) return normal(expected) === kind.type;
  // Stored as `owner_what_when.pdf`; only "what" may name the document, never the owner.
  const what = doc.fileName.split('_').slice(1).join('_') || doc.fileName;
  return normal(what).includes(kind.hint);
}

/** Where a student's onboarding documents stand. Files an admin merely attached do not count. */
export function checkEnrolment(
  documents: readonly StoredDocument[],
  trackName: string | null | undefined,
): EnrolmentCheck {
  const reviewed = documents.filter((doc) => doc.reviewStatus !== null);
  const count = (status: string) => reviewed.filter((doc) => doc.reviewStatus === status).length;
  const kinds = KINDS.filter((kind) => !kind.onTrack || trackName?.includes(kind.onTrack));
  const named = ({ type, label }: OnboardingDocumentKind) => ({ type, label });
  const missing = kinds.filter((kind) => !reviewed.some((doc) => isKind(doc, kind)));
  const approved = count('approved');
  return {
    ready: missing.length === 0 && approved === reviewed.length,
    required: kinds.map(named),
    missing: missing.map(named),
    pendingReview: count('pending'),
    rejected: count('rejected'),
  };
}

/** What stands in the way, for the admin who tried. */
export function enrolmentBlockedMessage(check: EnrolmentCheck): string {
  const parts: string[] = [];
  if (check.missing.length) {
    parts.push(`not received: ${check.missing.map((kind) => kind.label).join(', ')}`);
  }
  if (check.pendingReview) parts.push(`${check.pendingReview} waiting for review`);
  if (check.rejected) parts.push(`${check.rejected} rejected`);
  return `Every onboarding document must be approved first (${parts.join('; ')}). You can upload a document for the student, then review it.`;
}
