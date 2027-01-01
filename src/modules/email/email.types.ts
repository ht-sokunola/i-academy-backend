/**
 * Every email this service sends. Each key is an HTML file in `templates/` whose `{{ .Key }}`
 * placeholders are filled from the message's data.
 */
export const EMAIL_TEMPLATE_KEYS = [
  'accepted-application',
  'account-created',
  'account-locked',
  'applicant-link',
  'assessment-created',
  'assessment-expired',
  'assessment-graded',
  'assessment-ready',
  'assessment-reminder',
  'certificate-issued',
  'complete-application',
  'document-rejection',
  'email-layout',
  'id-card',
  'meeting-cancelled',
  'meeting-reminder',
  'meeting-rescheduled',
  'meeting-scheduled',
  'notification-copy',
  'onboarding-complete',
  'onboarding-received',
  'onboarding',
  'password-changed',
  'password-reset',
  'rejected-application',
  'student-assessment-assigned',
  'student-assessment-expired',
  'student-assessment-graded',
  'student-assessment-reminder',
  'successful-application',
  'user-invitation',
] as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

/** What is encrypted into the outbox row. */
export interface EmailPayload {
  /** Plain values; HTML-escaped when the template is rendered. */
  data: Record<string, string>;
  /** Values that are already safe HTML written by this service (never user input). */
  html?: Record<string, string>;
  /** Files in private storage to attach when the email is sent. */
  attachments?: StoredAttachment[];
}

export interface StoredAttachment {
  key: string;
  filename: string;
  contentType: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: Buffer; cid?: string; contentType: string }[];
}

/** Port for the email provider. Adapters: SMTP, log, in-memory. */
export interface EmailSender {
  /** Returns the provider message id. Throws `PermanentEmailError` for undeliverable messages. */
  send(message: {
    idempotencyKey: string;
    to: string;
    from: string;
    replyTo?: string;
    email: RenderedEmail;
  }): Promise<string>;
}

export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

/** A failure that retrying will not fix (bad address, rejected content). */
export class PermanentEmailError extends Error {}
