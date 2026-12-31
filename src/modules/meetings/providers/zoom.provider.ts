import {
  AttendanceUnavailableError,
  call,
  CallAttendance,
  CreatedCall,
  FORM,
  form,
  JSON_BODY,
  instant,
  list,
  MeetingProvider,
  NewCall,
  NewTime,
  record,
  string,
  text,
  ZoomCredentials,
} from './meeting-provider';

const SERVICE = 'Zoom';
const API = 'https://api.zoom.us/v2';
/** Enough pages for 3,000 joins; a class is far smaller. */
const MAX_PAGES = 10;

// UTC with a trailing Z: Zoom then ignores `timezone` for the start itself.
const utc = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
const length = (start: Date, end: Date) =>
  Math.max(1, Math.round((end.getTime() - start.getTime()) / 60_000));

/** Zoom through a Server-to-Server OAuth app; meetings belong to the app owner (`me`). */
export class ZoomProvider implements MeetingProvider {
  constructor(private readonly credentials: ZoomCredentials) {}

  private async token(): Promise<string> {
    const { account_id, client_id, client_secret } = this.credentials;
    const basic = Buffer.from(`${client_id}:${client_secret}`).toString('base64');
    const reply = await call(
      SERVICE,
      'https://zoom.us/oauth/token',
      {
        method: 'POST',
        headers: { ...FORM, Authorization: `Basic ${basic}` },
        body: form({ grant_type: 'account_credentials', account_id }),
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
    const reply = await call(SERVICE, `${API}/users/me/meetings`, {
      method: 'POST',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        topic: input.title,
        agenda: input.description.slice(0, 2000),
        type: 2,
        start_time: utc(input.start),
        duration: length(input.start, input.end),
        timezone: input.timezone,
        settings: {
          join_before_host: input.joinBeforeHost,
          auto_recording: input.record ? 'cloud' : 'none',
        },
      }),
    });
    const hostUrl = reply?.start_url;
    const passcode = reply?.password;
    return {
      id: text(reply, 'id', SERVICE),
      joinUrl: text(reply, 'join_url', SERVICE),
      ...(typeof hostUrl === 'string' && { hostUrl }),
      ...(typeof passcode === 'string' && passcode && { passcode }),
    };
  }

  /** `PATCH /meetings/{meetingId}` answers 204 with no body. */
  async update(id: string, time: NewTime): Promise<void> {
    const token = await this.token();
    await call(SERVICE, `${API}/meetings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        start_time: utc(time.start),
        duration: length(time.start, time.end),
        timezone: time.timezone,
      }),
    });
  }

  /**
   * `GET /past_meetings/{meetingId}/participants`: one entry each time someone joined. Needs a
   * Pro plan or higher and the `meeting:read:list_past_participants:admin` scope on the app.
   * Zoom leaves `user_email` empty for most people outside the host's account.
   */
  async attendance(id: string): Promise<CallAttendance[]> {
    const token = await this.token();
    const stretches: CallAttendance[] = [];
    let next = '';
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = form({ page_size: '300', ...(next && { next_page_token: next }) });
      const reply = await call(
        SERVICE,
        `${API}/past_meetings/${encodeURIComponent(id)}/participants?${query}`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        { allowMissing: true },
      );
      if (reply === null) {
        throw new AttendanceUnavailableError(
          'Zoom has no attendance for this meeting yet. It appears a little after the meeting ends.',
        );
      }
      for (const item of list(reply.participants)) {
        const person = record(item);
        const join = instant(person.join_time);
        const leave = instant(person.leave_time);
        if (!join || !leave) continue;
        stretches.push({
          email: string(person.user_email),
          name: string(person.name),
          join,
          leave,
        });
      }
      next = string(reply.next_page_token);
      if (!next) break;
    }
    return stretches;
  }

  async cancel(id: string): Promise<void> {
    const token = await this.token();
    await call(
      SERVICE,
      `${API}/meetings/${encodeURIComponent(id)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      { allowMissing: true },
    );
  }
}
