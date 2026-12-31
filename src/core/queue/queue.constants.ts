export const EMAIL_DISPATCH_QUEUE = 'email-dispatch';
export const MAINTENANCE_QUEUE = 'maintenance';

export const JOB_SEND_EMAIL = 'send-email';
export const JOB_OUTBOX_SWEEP = 'outbox-sweep';

export const ASSESSMENTS_QUEUE = 'assessments';
export const JOB_GENERATE_ASSESSMENT = 'generate-assessment';
export const JOB_ASSESSMENT_SWEEP = 'assessment-sweep';
/** One cohort's entry tests: make sure each of its tracks has one open. */
export const JOB_PROVISION_COHORT = 'provision-cohort-assessments';
/** The same check across every active cohort, as a repair pass. */
export const JOB_PROVISION_SWEEP = 'provision-sweep';

export const COHORTS_QUEUE = 'cohorts';
export const JOB_CLOSE_EXPIRED_APPLICATIONS = 'close-expired-applications';

export const APPLICATIONS_QUEUE = 'applications';
export const JOB_ASSESSMENT_NOTICES = 'assessment-notices';

export const NOTICES_QUEUE = 'notices';
/** Reminder emails for meetings about to start. */
export const JOB_MEETING_REMINDERS = 'meeting-reminders';
/** Students' assessment emails: open, closing soon, closed unattempted, marked. */
export const JOB_STUDENT_ASSESSMENT_NOTICES = 'student-assessment-notices';
