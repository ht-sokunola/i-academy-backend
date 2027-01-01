import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import type { NotificationsConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { EmailOutbox } from '../email/email-outbox.service';
import { formatMeetingTime, formatTimeZone } from '../meetings/meeting-mailer.service';
import { NotificationPolicy } from './notification-policy.service';

const MINUTE_MS = 60_000;

/**
 * Reminds everyone invited to a meeting shortly before it starts (`MEETING_REMINDER_MINUTES`).
 *
 * Nothing is scheduled when a meeting is made, so there is nothing to move or remove when it
 * changes: the worker asks every minute which meetings start within the lead time, and reads
 * each as it stands then. A cancelled meeting is not found; a moved one is found again at its
 * new time. Each email is keyed by meeting, start time and address, so however often the
 * worker looks, one person is reminded once about one start time.
 */
@Injectable()
export class MeetingReminders extends PrismaRepository {
  private readonly logger = new Logger(MeetingReminders.name);
  private readonly leadMs: number;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly outbox: EmailOutbox,
    private readonly policy: NotificationPolicy,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    const { meetingReminderMinutes } = config.getOrThrow<NotificationsConfig>('notifications');
    this.leadMs = meetingReminderMinutes * MINUTE_MS;
  }

  /** Queues the reminders that are due. Returns how many emails were written. */
  async sweep(): Promise<number> {
    if (!this.leadMs) return 0;
    const now = this.clock.now();
    const due = await this.db.meeting.findMany({
      where: {
        status: 'scheduled',
        startTime: { gt: now, lte: new Date(now.getTime() + this.leadMs) },
      },
      select: { id: true },
      orderBy: { startTime: 'asc' },
    });
    let sent = 0;
    for (const { id } of due) {
      try {
        const ids = await this.remind(id);
        await this.outbox.dispatch(ids);
        sent += ids.length;
      } catch (err) {
        this.logger.error({ err, meetingId: id }, 'Meeting reminder failed');
      }
    }
    if (sent) this.logger.log({ sent }, 'Meeting reminders queued');
    return sent;
  }

  /**
   * One meeting's reminders, written while its row is held: a cancellation or a move waits
   * for these to commit, or has already happened and is seen here.
   */
  @Transactional()
  private async remind(meetingId: string): Promise<string[]> {
    await this.db.$queryRaw`SELECT "id" FROM "meetings" WHERE "id" = ${meetingId}::uuid FOR SHARE`;
    const meeting = await this.db.meeting.findUnique({
      where: { id: meetingId },
      include: { participants: true },
    });
    const now = this.clock.now();
    if (!meeting || meeting.status !== 'scheduled') return [];
    const remindAt = meeting.startTime.getTime() - this.leadMs;
    if (meeting.startTime <= now || remindAt > now.getTime()) return [];
    // Scheduled or changed inside the lead time: the email about that is notice enough.
    if (meeting.updatedAt.getTime() > remindAt) return [];

    const key = (email: string) =>
      `meeting-reminder:${meeting.id}:${meeting.startTime.toISOString()}:${email.toLowerCase()}`;
    const allowed = await this.policy.recipients(
      'session.reminder',
      // Invited with their cohort and withdrawn since: they are not expected any more.
      await this.policy.withoutWithdrawn(meeting.participants),
    );
    const written = await this.outbox.alreadyWritten(allowed.map((person) => key(person.email)));
    const startsAt = new Intl.DateTimeFormat('en-GB', {
      timeZone: meeting.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(meeting.startTime);

    const ids: string[] = [];
    for (const person of allowed) {
      if (written.has(key(person.email))) continue;
      const id = await this.outbox.enqueueOnce(key(person.email), {
        template: 'meeting-reminder',
        to: person.email,
        userId: person.userId,
        subject: `Reminder: ${meeting.title} starts at ${startsAt}`,
        data: {
          Name: person.name?.trim() || 'there',
          Email: person.email,
          MeetingTitle: meeting.title,
          MeetingTime: formatMeetingTime(meeting.startTime, meeting.endTime, meeting.timezone),
          Timezone: formatTimeZone(meeting.startTime, meeting.timezone),
          StartsAt: startsAt,
          OrganizerName: meeting.organizerName,
          JoinUrl: meeting.joinUrl,
        },
      });
      if (id) ids.push(id);
    }
    return ids;
  }
}
