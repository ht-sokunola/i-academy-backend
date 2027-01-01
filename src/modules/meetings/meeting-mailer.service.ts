import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { EmailOutbox, OutboxMessage } from '../email/email-outbox.service';
import { NoticeKind, NotificationPolicy } from '../notifications/notification-policy.service';

/** The parts of a meeting its emails need. */
export interface MailedMeeting {
  title: string;
  startTime: Date;
  endTime: Date;
  timezone: string;
  joinUrl: string;
  participants: { email: string; userId: string | null; name: string | null; named: boolean }[];
}

/** Whoever scheduled, moved or cancelled the meeting. They are never emailed about it. */
export interface Actor {
  id: string;
  email: string;
  name: string;
}

const parts = (date: Date, timeZone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).format(date);
const DAY = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } as const;
const CLOCK_TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

/** "Thursday 21 January 2027, 10:00 to 11:00", on the clock of the meeting's own time zone. */
export function formatMeetingTime(start: Date, end: Date, timeZone: string): string {
  const day = (date: Date) => parts(date, timeZone, DAY).replace(',', '');
  const time = (date: Date) => parts(date, timeZone, CLOCK_TIME);
  const sameDay = day(start) === day(end);
  return `${day(start)}, ${time(start)} to ${sameDay ? '' : `${day(end)}, `}${time(end)}`;
}

/** "Africa/Lagos (GMT+1)"; plain "UTC" needs no offset. */
export function formatTimeZone(at: Date, timeZone: string): string {
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'shortOffset' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value;
  return offset && timeZone !== 'UTC' ? `${timeZone} (${offset})` : timeZone;
}

/**
 * Tells a meeting's participants when it is scheduled, moved or cancelled. The emails are
 * written to the outbox after the request has answered, so a slow or failing mail queue can
 * neither delay nor fail the meeting itself.
 */
@Injectable()
export class MeetingMailer implements OnModuleDestroy {
  private readonly logger = new Logger(MeetingMailer.name);
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly outbox: EmailOutbox,
    private readonly policy: NotificationPolicy,
  ) {}

  scheduled(meeting: MailedMeeting, by: Actor): void {
    const kind = 'session.scheduled';
    this.tell(kind, meeting, by, 'meeting-scheduled', `Meeting invitation: ${meeting.title}`, {
      OrganizerName: by.name,
    });
  }

  rescheduled(meeting: MailedMeeting, by: Actor, was: { startTime: Date; endTime: Date }): void {
    const kind = 'session.rescheduled';
    this.tell(kind, meeting, by, 'meeting-rescheduled', `Meeting rescheduled: ${meeting.title}`, {
      ChangedBy: by.name,
      PreviousTime: formatMeetingTime(was.startTime, was.endTime, meeting.timezone),
    });
  }

  cancelled(meeting: MailedMeeting, by: Actor, reason: string | null): void {
    const kind = 'session.cancelled';
    this.tell(kind, meeting, by, 'meeting-cancelled', `Meeting cancelled: ${meeting.title}`, {
      ChangedBy: by.name,
      Reason: reason || 'No reason was given.',
    });
  }

  /** Resolves once every email asked for so far is in the outbox (or has failed and been logged). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all(this.pending);
  }

  /** Lets emails already asked for reach the outbox before the app stops. */
  onModuleDestroy(): Promise<void> {
    return this.idle();
  }

  private tell(
    kind: NoticeKind,
    meeting: MailedMeeting,
    by: Actor,
    template: OutboxMessage['template'],
    subject: string,
    extra: Record<string, string>,
  ): void {
    const actorEmail = by.email.toLowerCase();
    const recipients = meeting.participants.filter(
      (person) => person.userId !== by.id && person.email.toLowerCase() !== actorEmail,
    );
    if (!recipients.length) return;
    const shared = {
      MeetingTitle: meeting.title,
      MeetingTime: formatMeetingTime(meeting.startTime, meeting.endTime, meeting.timezone),
      Timezone: formatTimeZone(meeting.startTime, meeting.timezone),
      JoinUrl: meeting.joinUrl,
      ...extra,
    };
    const work = this.queue(
      kind,
      recipients.map((person) => ({
        template,
        to: person.email,
        userId: person.userId ?? null,
        named: person.named,
        subject,
        data: { ...shared, Name: person.name?.trim() || 'there', Email: person.email },
      })),
    ).finally(() => this.pending.delete(work));
    this.pending.add(work);
  }

  private async queue(
    kind: NoticeKind,
    messages: (OutboxMessage & { userId: string | null; named: boolean })[],
  ): Promise<void> {
    // Defer past the current request, so it answers before any email is written.
    await new Promise((resolve) => setImmediate(resolve));
    const ids: string[] = [];
    let wanted: OutboxMessage[] = [];
    try {
      // People who switched these emails off are left out; guests have no switch.
      // As are students who have withdrawn since their cohort was invited.
      const present = await this.policy.withoutWithdrawn(messages);
      wanted = (await this.policy.recipients(kind, present)).map(
        ({ named: _, ...message }) => message,
      );
    } catch (err) {
      this.logger.error({ err, kind }, 'Meeting emails were not queued');
    }
    for (const message of wanted) {
      try {
        ids.push(await this.outbox.enqueue(message));
      } catch (err) {
        // No address in the log: one line per failure is enough to notice and count.
        this.logger.error({ err, template: message.template }, 'Meeting email was not queued');
      }
    }
    await this.outbox.dispatch(ids);
  }
}
