import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '../../core/prisma/prisma.repository';

/** The four switches a person saves, under the names the portal sends. */
export interface NotificationPreferences {
  email_notifications: boolean;
  sms_notifications: boolean;
  push_notifications: boolean;
  weekly_reports: boolean;
}
export type PreferenceKey = keyof NotificationPreferences;

/** What someone who never saved preferences gets. */
export const DEFAULT_PREFERENCES: NotificationPreferences = {
  email_notifications: true,
  sms_notifications: false,
  push_notifications: true,
  weekly_reports: true,
};

/** Mail that is part of using the service. No switch stops it. */
const ALWAYS = 'always';

/**
 * Every kind of message this service sends, and what decides whether its email goes out:
 * `always` for transactional mail, otherwise the stored switch that governs it.
 *
 * The stored names are older than what they now control (there is no SMS and no browser push),
 * so the mapping is spelt out here and nowhere else:
 *
 * - `email_notifications`: updates about sessions and assessments. It is also the master
 *   switch: off stops every optional email, whatever the other three say.
 * - `push_notifications`: reminders (a session about to start, an assessment about to close).
 * - `weekly_reports`: results (the score once an assessment is marked).
 * - `sms_notifications`: an email copy of notifications staff send to the portal inbox.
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
  'session.scheduled': 'email_notifications',
  'session.rescheduled': 'email_notifications',
  'session.cancelled': 'email_notifications',
  'assessment.assigned': 'email_notifications',
  'assessment.expired': 'email_notifications',
  'session.reminder': 'push_notifications',
  'assessment.reminder': 'push_notifications',
  'assessment.graded': 'weekly_reports',
  'notification.copy': 'sms_notifications',
} as const satisfies Record<string, PreferenceKey | typeof ALWAYS>;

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
  return preferences.email_notifications && preferences[rule];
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

  private async saved(userIds: string[]): Promise<Map<string, NotificationPreferences>> {
    if (!userIds.length) return new Map();
    const rows = await this.db.notificationPreference.findMany({
      where: { userId: { in: userIds } },
    });
    return new Map(
      rows.map((row) => [
        row.userId,
        {
          email_notifications: row.emailNotifications,
          sms_notifications: row.smsNotifications,
          push_notifications: row.pushNotifications,
          weekly_reports: row.weeklyReports,
        },
      ]),
    );
  }
}
