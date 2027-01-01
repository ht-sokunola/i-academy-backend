import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { StudentStatus } from '../../generated/prisma/enums';

/** The switches a person saves, under the names the API uses. */
export interface NotificationPreferences {
  /** The master switch: off stops every optional email, whatever the others say. */
  email_enabled: boolean;
  /** Updates about sessions and assessments. */
  update_emails: boolean;
  /** Reminders: a session about to start, an assessment about to close. */
  reminder_emails: boolean;
  /** The score once an assessment is marked. */
  result_emails: boolean;
  /** An email copy of notifications staff send to the portal inbox. */
  inbox_copy_emails: boolean;
}
export type PreferenceKey = keyof NotificationPreferences;
/** A switch for one kind of email. `email_enabled` is not one: it sits above them all. */
export type CategoryKey = Exclude<PreferenceKey, 'email_enabled'>;

/** What someone who never saved preferences gets. */
export const DEFAULT_PREFERENCES: NotificationPreferences = {
  email_enabled: true,
  update_emails: true,
  reminder_emails: true,
  result_emails: true,
  inbox_copy_emails: false,
};

/**
 * The names these switches had before decision 34, and what each is now. The API still accepts
 * them on input so a portal built before the rename keeps working; it never returns them.
 * `email_notifications` used to be both the master switch and the switch for updates; it maps
 * to the master switch only, and `update_emails` is left as stored.
 */
export const DEPRECATED_PREFERENCE_NAMES = {
  email_notifications: 'email_enabled',
  push_notifications: 'reminder_emails',
  weekly_reports: 'result_emails',
  sms_notifications: 'inbox_copy_emails',
} as const satisfies Record<string, PreferenceKey>;

/** A stored row as the switches above. */
export const fromRow = (row: {
  emailEnabled: boolean;
  updateEmails: boolean;
  reminderEmails: boolean;
  resultEmails: boolean;
  inboxCopyEmails: boolean;
}): NotificationPreferences => ({
  email_enabled: row.emailEnabled,
  update_emails: row.updateEmails,
  reminder_emails: row.reminderEmails,
  result_emails: row.resultEmails,
  inbox_copy_emails: row.inboxCopyEmails,
});

/** Mail that is part of using the service. No switch stops it. */
const ALWAYS = 'always';

/**
 * Every kind of message this service sends, and what decides whether its email goes out:
 * `always` for transactional mail, otherwise the switch for its kind. An optional email is
 * sent only when both `email_enabled` and that switch are on.
 */
export const NOTICE_RULES = {
  // Transactional: never switchable.
  'account.setup': ALWAYS,
  'account.password_reset': ALWAYS,
  'account.security': ALWAYS,
  'application.link': ALWAYS,
  'application.progress': ALWAYS,
  'application.entry_test': ALWAYS,
  'application.decision': ALWAYS,
  'application.onboarding': ALWAYS,
  'staff.email': ALWAYS,
  'certificate.issued': ALWAYS,
  // Optional.
  'session.scheduled': 'update_emails',
  'session.rescheduled': 'update_emails',
  'session.cancelled': 'update_emails',
  'assessment.assigned': 'update_emails',
  'assessment.expired': 'update_emails',
  'session.reminder': 'reminder_emails',
  'assessment.reminder': 'reminder_emails',
  'assessment.graded': 'result_emails',
  'notification.copy': 'inbox_copy_emails',
} as const satisfies Record<string, CategoryKey | typeof ALWAYS>;

export type NoticeKind = keyof typeof NOTICE_RULES;

/** The portal inbox is where notifications live, so it has no switch. */
export type NoticeChannel = 'email' | 'in_app';

export const isTransactional = (kind: NoticeKind): boolean => NOTICE_RULES[kind] === ALWAYS;

/** The one rule, on preferences already in hand. */
export function allows(
  kind: NoticeKind,
  channel: NoticeChannel,
  preferences: NotificationPreferences = DEFAULT_PREFERENCES,
): boolean {
  if (channel === 'in_app') return true;
  const rule = NOTICE_RULES[kind];
  if (rule === ALWAYS) return true;
  return preferences.email_enabled && preferences[rule];
}

/**
 * Answers "may we send this kind of message to this person by this channel?". Every sender
 * of optional mail asks here; nothing else reads `notification_preferences` to decide.
 */
@Injectable()
export class NotificationPolicy extends PrismaRepository {
  /** `userId` is null for someone with no account (an outside guest): they get the defaults. */
  async maySend(
    kind: NoticeKind,
    userId: string | null,
    channel: NoticeChannel = 'email',
  ): Promise<boolean> {
    if (channel === 'in_app' || isTransactional(kind) || !userId) return allows(kind, channel);
    return allows(kind, channel, (await this.saved([userId])).get(userId));
  }

  /** The same question for many people at once: those who may be sent it, in the order given. */
  async recipients<T extends { userId: string | null }>(
    kind: NoticeKind,
    people: readonly T[],
    channel: NoticeChannel = 'email',
  ): Promise<T[]> {
    if (channel === 'in_app' || isTransactional(kind)) return [...people];
    const ids = [...new Set(people.flatMap((person) => (person.userId ? [person.userId] : [])))];
    const saved = await this.saved(ids);
    return people.filter((person) =>
      allows(kind, channel, person.userId ? saved.get(person.userId) : undefined),
    );
  }

  /**
   * Leaves out students who have withdrawn, except anyone who was picked by name (`named`).
   * Ask this wherever a list of people was drawn up before the message is sent.
   */
  async withoutWithdrawn<T extends { userId: string | null; named: boolean }>(
    people: readonly T[],
  ): Promise<T[]> {
    const ids = people.flatMap((person) => (person.userId && !person.named ? [person.userId] : []));
    if (!ids.length) return [...people];
    const left = await this.db.student.findMany({
      where: { userId: { in: ids }, status: StudentStatus.WITHDRAWN },
      select: { userId: true },
    });
    const gone = new Set(left.map((student) => student.userId));
    return people.filter((person) => person.named || !person.userId || !gone.has(person.userId));
  }

  private async saved(userIds: string[]): Promise<Map<string, NotificationPreferences>> {
    if (!userIds.length) return new Map();
    const rows = await this.db.notificationPreference.findMany({
      where: { userId: { in: userIds } },
    });
    return new Map(rows.map((row) => [row.userId, fromRow(row)]));
  }
}
