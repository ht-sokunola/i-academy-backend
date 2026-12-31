import { generateKeyPairSync } from 'node:crypto';
import { GoogleMeetProvider } from './google-meet.provider';
import { AttendanceUnavailableError, MeetingProviderError, NewCall } from './meeting-provider';
import { TeamsProvider } from './teams.provider';
import { ZoomProvider } from './zoom.provider';

const call: NewCall = {
  title: 'Week 3 class',
  description: 'Threat modelling',
  start: new Date('2027-01-21T09:00:00.000Z'),
  end: new Date('2027-01-21T10:30:00.000Z'),
  timezone: 'Africa/Lagos',
  joinBeforeHost: true,
  record: true,
};

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Answers each request in turn and records what was sent. */
function replies(...answers: { status?: number; body?: unknown }[]): Sent[] {
  const sent: Sent[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    sent.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const answer = answers[sent.length - 1] ?? {};
    const text = answer.body === undefined ? '' : JSON.stringify(answer.body);
    return Promise.resolve(new Response(text || null, { status: answer.status ?? 200 }));
  });
  return sent;
}

afterEach(() => jest.restoreAllMocks());

const moved = {
  start: new Date('2027-01-22T14:00:00.000Z'),
  end: new Date('2027-01-22T15:30:00.000Z'),
  timezone: 'Europe/London',
};

describe('ZoomProvider', () => {
  const zoom = new ZoomProvider({ account_id: 'acc', client_id: 'cid', client_secret: 'shh' });

  it('signs in with the account credentials and schedules the meeting in UTC', async () => {
    const sent = replies(
      { body: { access_token: 'tok' } },
      {
        body: {
          id: 987,
          join_url: 'https://zoom.us/j/987',
          start_url: 'https://zoom.us/s/987',
          password: 'p1',
        },
      },
    );
    await expect(zoom.create(call)).resolves.toEqual({
      id: '987',
      joinUrl: 'https://zoom.us/j/987',
      hostUrl: 'https://zoom.us/s/987',
      passcode: 'p1',
    });
    expect(sent[0]).toMatchObject({ url: 'https://zoom.us/oauth/token', method: 'POST' });
    expect(sent[0].headers.Authorization).toBe(
      `Basic ${Buffer.from('cid:shh').toString('base64')}`,
    );
    expect(sent[0].body).toBe('grant_type=account_credentials&account_id=acc');
    expect(sent[1].url).toBe('https://api.zoom.us/v2/users/me/meetings');
    expect(sent[1].headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(sent[1].body)).toMatchObject({
      topic: 'Week 3 class',
      type: 2,
      start_time: '2027-01-21T09:00:00Z',
      duration: 90,
      timezone: 'Africa/Lagos',
      settings: { join_before_host: true, auto_recording: 'cloud' },
    });
  });

  it('reports refused credentials without echoing the reply, and treats a missing call as cancelled', async () => {
    replies({ status: 401, body: { reason: 'Invalid client_id or client_secret shh' } });
    const error = await zoom.verify().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetingProviderError);
    expect((error as MeetingProviderError).rejected).toBe(true);
    expect((error as Error).message).not.toContain('shh');

    jest.restoreAllMocks();
    const sent = replies({ body: { access_token: 'tok' } }, { status: 404 });
    await expect(zoom.cancel('987')).resolves.toBeUndefined();
    expect(sent[1]).toMatchObject({ url: 'https://api.zoom.us/v2/meetings/987', method: 'DELETE' });
  });

  it('moves a meeting with a PATCH that answers 204, and passes a refusal on', async () => {
    const sent = replies({ body: { access_token: 'tok' } }, { status: 204 });
    await expect(zoom.update('987', moved)).resolves.toBeUndefined();
    expect(sent[1]).toMatchObject({ url: 'https://api.zoom.us/v2/meetings/987', method: 'PATCH' });
    expect(JSON.parse(sent[1].body)).toEqual({
      start_time: '2027-01-22T14:00:00Z',
      duration: 90,
      timezone: 'Europe/London',
    });

    jest.restoreAllMocks();
    replies({ body: { access_token: 'tok' } }, { status: 400, body: { code: 300 } });
    const error = await zoom.update('987', moved).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetingProviderError);
    expect((error as MeetingProviderError).rejected).toBe(true);
  });

  it('reads past participants page by page, one entry per join', async () => {
    const sent = replies(
      { body: { access_token: 'tok' } },
      {
        body: {
          next_page_token: 'page two',
          participants: [
            {
              name: 'Ada Obi',
              user_email: 'ada@example.com',
              join_time: '2027-01-21T09:01:00Z',
              leave_time: '2027-01-21T09:20:00Z',
            },
            // Still in the call: no leave time yet.
            { name: 'Bola', user_email: 'bola@example.com', join_time: '2027-01-21T09:01:00Z' },
          ],
        },
      },
      {
        body: {
          next_page_token: '',
          participants: [
            // Outside the host's account: Zoom withholds the email.
            {
              name: 'Guest',
              user_email: '',
              join_time: '2027-01-21T09:00:00Z',
              leave_time: '2027-01-21T10:00:00Z',
            },
          ],
        },
      },
    );
    await expect(zoom.attendance('987')).resolves.toEqual([
      {
        email: 'ada@example.com',
        name: 'Ada Obi',
        join: new Date('2027-01-21T09:01:00Z'),
        leave: new Date('2027-01-21T09:20:00Z'),
      },
      {
        email: '',
        name: 'Guest',
        join: new Date('2027-01-21T09:00:00Z'),
        leave: new Date('2027-01-21T10:00:00Z'),
      },
    ]);
    expect(sent[1]).toMatchObject({
      url: 'https://api.zoom.us/v2/past_meetings/987/participants?page_size=300',
      method: 'GET',
    });
    expect(sent[2].url).toBe(
      'https://api.zoom.us/v2/past_meetings/987/participants?page_size=300&next_page_token=page+two',
    );
  });

  it('says attendance is not ready when Zoom does not know the meeting was held', async () => {
    replies({ body: { access_token: 'tok' } }, { status: 404, body: { code: 3001 } });
    const error = await zoom.attendance('987').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AttendanceUnavailableError);
    expect((error as Error).message).toContain('no attendance');
  });
});

describe('TeamsProvider', () => {
  const teams = new TeamsProvider({
    tenant_id: 'tenant',
    client_id: 'cid',
    client_secret: 'shh',
    organizer_user_id: 'user-1',
  });

  it('uses the app’s own token and creates the meeting for the organiser', async () => {
    const sent = replies(
      { body: { access_token: 'tok' } },
      { body: { id: 'MSo1', joinWebUrl: 'https://teams.microsoft.com/l/meetup-join/1' } },
    );
    await expect(teams.create(call)).resolves.toEqual({
      id: 'MSo1',
      joinUrl: 'https://teams.microsoft.com/l/meetup-join/1',
    });
    expect(sent[0].url).toBe('https://login.microsoftonline.com/tenant/oauth2/v2.0/token');
    expect(new URLSearchParams(sent[0].body).get('scope')).toBe(
      'https://graph.microsoft.com/.default',
    );
    expect(sent[1].url).toBe('https://graph.microsoft.com/v1.0/users/user-1/onlineMeetings');
    expect(JSON.parse(sent[1].body)).toMatchObject({
      subject: 'Week 3 class',
      startDateTime: '2027-01-21T09:00:00.000Z',
      endDateTime: '2027-01-21T10:30:00.000Z',
      recordAutomatically: true,
    });
  });

  it('sends both times when it moves a meeting', async () => {
    const sent = replies({ body: { access_token: 'tok' } }, { body: { id: 'MSo1' } });
    await expect(teams.update('MSo1', moved)).resolves.toBeUndefined();
    expect(sent[1]).toMatchObject({
      url: 'https://graph.microsoft.com/v1.0/users/user-1/onlineMeetings/MSo1',
      method: 'PATCH',
    });
    expect(JSON.parse(sent[1].body)).toEqual({
      startDateTime: '2027-01-22T14:00:00.000Z',
      endDateTime: '2027-01-22T15:30:00.000Z',
    });
  });

  it('reads every attendance report’s records, one entry per interval', async () => {
    const reports =
      'https://graph.microsoft.com/v1.0/users/user-1/onlineMeetings/MSo1/attendanceReports';
    const sent = replies(
      { body: { access_token: 'tok' } },
      { body: { value: [{ id: 'r1', attendanceRecords: [] }] } },
      {
        body: {
          '@odata.nextLink': `${reports}/r1/attendanceRecords?$skiptoken=2`,
          value: [
            {
              emailAddress: 'Ada@Example.com',
              identity: { displayName: 'Ada Obi' },
              attendanceIntervals: [
                { joinDateTime: '2027-01-21T09:01:00.5Z', leaveDateTime: '2027-01-21T09:20:00Z' },
                { joinDateTime: '2027-01-21T09:25:00Z', leaveDateTime: '2027-01-21T09:58:00Z' },
              ],
            },
          ],
        },
      },
      {
        body: {
          // A link that leaves Graph is never followed: the token would go with it.
          '@odata.nextLink': 'https://elsewhere.example/steal',
          value: [
            {
              emailAddress: null,
              identity: { displayName: 'Phone caller' },
              attendanceIntervals: [
                { joinDateTime: '2027-01-21T09:00:00Z', leaveDateTime: '2027-01-21T10:00:00Z' },
              ],
            },
          ],
        },
      },
    );
    const stretches = await teams.attendance('MSo1');
    expect(stretches).toHaveLength(3);
    expect(stretches[0]).toEqual({
      email: 'Ada@Example.com',
      name: 'Ada Obi',
      join: new Date('2027-01-21T09:01:00.5Z'),
      leave: new Date('2027-01-21T09:20:00Z'),
    });
    expect(stretches[2]).toMatchObject({ email: '', name: 'Phone caller' });
    expect(sent.map((request) => request.url).slice(1)).toEqual([
      reports,
      `${reports}/r1/attendanceRecords`,
      `${reports}/r1/attendanceRecords?$skiptoken=2`,
    ]);
    expect(sent[2].headers.Authorization).toBe('Bearer tok');
  });

  it('explains a missing report, and a missing permission, in plain words', async () => {
    replies({ body: { access_token: 'tok' } }, { body: { value: [] } });
    const none = await teams.attendance('MSo1').catch((caught: unknown) => caught);
    expect(none).toBeInstanceOf(AttendanceUnavailableError);
    expect((none as Error).message).toContain('no attendance report');

    jest.restoreAllMocks();
    replies({ body: { access_token: 'tok' } }, { status: 403, body: { error: 'Forbidden' } });
    const denied = await teams.attendance('MSo1').catch((caught: unknown) => caught);
    expect(denied).toBeInstanceOf(AttendanceUnavailableError);
    expect((denied as Error).message).toContain('OnlineMeetingArtifact.Read.All');
  });
});

describe('GoogleMeetProvider', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const meet = new GoogleMeetProvider({
    client_email: 'svc@project.iam.gserviceaccount.com',
    // As pasted from a JSON key file, with escaped newlines.
    private_key: pem.replace(/\n/g, '\\n'),
    organizer_email: 'classes@example.com',
  });

  it('signs a token request as the organiser and asks the calendar for a Meet link', async () => {
    const sent = replies(
      { body: { access_token: 'tok' } },
      { body: { id: 'evt1', hangoutLink: 'https://meet.google.com/abc-defg-hij' } },
    );
    await expect(meet.create(call)).resolves.toEqual({
      id: 'evt1',
      joinUrl: 'https://meet.google.com/abc-defg-hij',
    });
    const form = new URLSearchParams(sent[0].body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [, claims] = (form.get('assertion') ?? '').split('.');
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      iss: 'svc@project.iam.gserviceaccount.com',
      sub: 'classes@example.com',
      aud: 'https://oauth2.googleapis.com/token',
    });
    expect(sent[1].url).toContain('/calendars/primary/events?conferenceDataVersion=1');
    expect(JSON.parse(sent[1].body)).toMatchObject({
      summary: 'Week 3 class',
      start: { dateTime: '2027-01-21T09:00:00.000Z', timeZone: 'Africa/Lagos' },
      conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });
  });

  it('patches only the times, so the Meet link stays, and cannot read attendance', async () => {
    const sent = replies({ body: { access_token: 'tok' } }, { body: { id: 'evt1' } });
    await expect(meet.update('evt1', moved)).resolves.toBeUndefined();
    expect(sent[1]).toMatchObject({
      url: 'https://www.googleapis.com/calendar/v3/calendars/primary/events/evt1',
      method: 'PATCH',
    });
    expect(JSON.parse(sent[1].body)).toEqual({
      start: { dateTime: '2027-01-22T14:00:00.000Z', timeZone: 'Europe/London' },
      end: { dateTime: '2027-01-22T15:30:00.000Z', timeZone: 'Europe/London' },
    });

    await expect(meet.attendance()).rejects.toBeInstanceOf(AttendanceUnavailableError);
    // No request was made for it.
    expect(sent).toHaveLength(2);
  });

  it('says so when the key is not a key', async () => {
    const broken = new GoogleMeetProvider({
      client_email: 'svc@project.iam.gserviceaccount.com',
      private_key: 'not a key',
      organizer_email: 'classes@example.com',
    });
    replies();
    await expect(broken.verify()).rejects.toThrow('not a valid key');
  });
});
