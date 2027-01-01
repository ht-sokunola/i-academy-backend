import { checkEnrolment, enrolmentBlockedMessage } from './onboarding-documents';

const doc = (type: string | null, reviewStatus: string | null, fileName = 'x.pdf') => ({
  fileName,
  reviewStatus,
  ocrMetadata: type ? { expectedType: type } : null,
});
const all = (status: string) => [
  doc('letter_of_recommendation', status),
  doc('code-of-conduct', status),
  doc('photo_media_consent', status),
];

describe('checkEnrolment', () => {
  it('is ready only when every required document is approved', () => {
    expect(checkEnrolment(all('approved'), 'Cloud').ready).toBe(true);
    expect(checkEnrolment([], 'Cloud')).toMatchObject({ ready: false, pendingReview: 0 });
    expect(checkEnrolment(all('pending'), 'Cloud')).toMatchObject({
      ready: false,
      missing: [],
      pendingReview: 3,
    });
    const oneRejected = [...all('approved'), doc('passport', 'rejected')];
    expect(checkEnrolment(oneRejected, 'Cloud')).toMatchObject({ ready: false, rejected: 1 });
  });

  it('does not take an unrelated approved file, or an attachment, for a required one', () => {
    const check = checkEnrolment([doc('passport', 'approved'), doc('code_of_conduct', null)], null);
    expect(check.missing.map((kind) => kind.type)).toEqual([
      'letter_of_recommendation',
      'code_of_conduct',
      'photo_media_consent',
    ]);
    expect(enrolmentBlockedMessage(check)).toContain('not received: Letter of recommendation');
  });

  it('asks for the indemnity form on Security+ tracks only', () => {
    expect(checkEnrolment(all('approved'), 'CompTIA Security+').missing).toEqual([
      { type: 'disclaimer_indemnity', label: 'Disclaimer/indemnity form' },
    ]);
  });

  it('reads the kind from the stored name when none was recorded, never from the owner', () => {
    const files = [
      doc(null, 'approved', 'ada-obi_letter-of-recommendation_2026.pdf'),
      doc(null, 'approved', 'ada-obi_code-of-conduct_2026.pdf'),
      doc(null, 'approved', 'consent-obi_passport_2026.pdf'),
    ];
    expect(checkEnrolment(files, null).missing.map((kind) => kind.type)).toEqual([
      'photo_media_consent',
    ]);
  });
});
