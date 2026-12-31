import { createSign, randomUUID } from 'node:crypto';
import {
  AttendanceUnavailableError,
  call,
  CallAttendance,
  CreatedCall,
  FORM,
  form,
  GoogleMeetCredentials,
  JSON_BODY,
  MeetingProvider,
  MeetingProviderError,
  NewCall,
  NewTime,
  text,
} from './meeting-provider';

const SERVICE = 'Google Meet';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/**
 * Google Meet through a calendar event with a Meet link. A service account signs in as the
 * organiser, which needs domain-wide delegation for the calendar events scope.
 */
export class GoogleMeetProvider implements MeetingProvider {
  constructor(private readonly credentials: GoogleMeetCredentials) {}

  private assertion(now: Date): string {
    const issued = Math.floor(now.getTime() / 1000);
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64url(
      JSON.stringify({
        iss: this.credentials.client_email,
        sub: this.credentials.organizer_email,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: issued,
        exp: issued + 600,
      }),
    );
    try {
      // Keys pasted from a JSON key file often keep their escaped newlines.
      const key = this.credentials.private_key.replace(/\\n/g, '\n');
      const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key);
      return `${header}.${claims}.${base64url(signature)}`;
    } catch {
      throw new MeetingProviderError('The Google service account key is not a valid key.', true);
    }
  }

  private async token(): Promise<string> {
    const reply = await call(
      SERVICE,
      TOKEN_URL,
      {
        method: 'POST',
        headers: FORM,
        body: form({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: this.assertion(new Date()),
        }),
      },
      { signIn: true },
    );
    return text(reply, 'access_token', SERVICE);
  }

  async verify(): Promise<void> {
    await this.token();
  }

  async create(input: NewCall): Promise<CreatedCall> {
    const token = await this.token();
    const reply = await call(SERVICE, `${EVENTS}?conferenceDataVersion=1`, {
      method: 'POST',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        summary: input.title,
        description: input.description,
        start: { dateTime: input.start.toISOString(), timeZone: input.timezone },
        end: { dateTime: input.end.toISOString(), timeZone: input.timezone },
        conferenceData: {
          createRequest: {
            requestId: randomUUID(),
            conferenceSolutionKey: { type: 'hangoutsMeet' },
          },
        },
      }),
    });
    return { id: text(reply, 'id', SERVICE), joinUrl: text(reply, 'hangoutLink', SERVICE) };
  }

  /** A patch leaves what it does not name alone, so the Meet link survives. */
  async update(id: string, time: NewTime): Promise<void> {
    const token = await this.token();
    await call(SERVICE, `${EVENTS}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        start: { dateTime: time.start.toISOString(), timeZone: time.timezone },
        end: { dateTime: time.end.toISOString(), timeZone: time.timezone },
      }),
    });
  }

  /**
   * Not available. Join and leave times live in the Meet REST API (conference records), which
   * needs the `meetings.space.readonly` scope added to the service account's domain-wide
   * delegation, and it names people by user id, not email: matching them to invitees needs the
   * People API as well. The calendar events scope held here reaches none of that.
   */
  attendance(): Promise<CallAttendance[]> {
    return Promise.reject(
      new AttendanceUnavailableError(
        'Google Meet attendance cannot be pulled with the current setup: it needs extra Google Workspace permissions that have not been granted. Mark attendance by hand.',
      ),
    );
  }

  async cancel(id: string): Promise<void> {
    const token = await this.token();
    await deleteEvent(`${EVENTS}/${encodeURIComponent(id)}`, token);
  }
}

/** Google answers 410 for an event already deleted; that is as good as deleted. */
async function deleteEvent(url: string, token: string): Promise<void> {
  try {
    await call(
      SERVICE,
      url,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      { allowMissing: true },
    );
  } catch (error) {
    if (!(error instanceof MeetingProviderError) || !error.message.includes('(410)')) throw error;
  }
}
