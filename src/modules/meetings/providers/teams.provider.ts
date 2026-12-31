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
  MeetingProviderError,
  NewCall,
  NewTime,
  record,
  string,
  TeamsCredentials,
  text,
} from './meeting-provider';

const SERVICE = 'Microsoft Teams';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const MAX_PAGES = 10;

/**
 * Teams through an Entra app registration with the `OnlineMeetings.ReadWrite.All` application
 * permission and an application access policy for the organiser. Reading attendance also needs
 * the `OnlineMeetingArtifact.Read.All` application permission.
 */
export class TeamsProvider implements MeetingProvider {
  constructor(private readonly credentials: TeamsCredentials) {}

  private get meetings(): string {
    return `${GRAPH}/users/${encodeURIComponent(this.credentials.organizer_user_id)}/onlineMeetings`;
  }

  private async token(): Promise<string> {
    const { tenant_id, client_id, client_secret } = this.credentials;
    const reply = await call(
      SERVICE,
      `https://login.microsoftonline.com/${encodeURIComponent(tenant_id)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: FORM,
        body: form({
          grant_type: 'client_credentials',
          client_id,
          client_secret,
          scope: 'https://graph.microsoft.com/.default',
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
    const reply = await call(SERVICE, this.meetings, {
      method: 'POST',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        subject: input.title,
        startDateTime: input.start.toISOString(),
        endDateTime: input.end.toISOString(),
        recordAutomatically: input.record,
        lobbyBypassSettings: { scope: input.joinBeforeHost ? 'everyone' : 'organization' },
      }),
    });
    return { id: text(reply, 'id', SERVICE), joinUrl: text(reply, 'joinWebUrl', SERVICE) };
  }

  /** Graph wants both times whenever either changes. */
  async update(id: string, time: NewTime): Promise<void> {
    const token = await this.token();
    await call(SERVICE, `${this.meetings}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        startDateTime: time.start.toISOString(),
        endDateTime: time.end.toISOString(),
      }),
    });
  }

  /**
   * Teams writes one attendance report each time the meeting is held (the 50 latest are
   * listed); each report's records carry a person's join and leave intervals.
   */
  async attendance(id: string): Promise<CallAttendance[]> {
    const token = await this.token();
    const headers = { Authorization: `Bearer ${token}` };
    const reports = `${this.meetings}/${encodeURIComponent(id)}/attendanceReports`;
    const get = async (url: string) => {
      try {
        return await call(SERVICE, url, { method: 'GET', headers }, { allowMissing: true });
      } catch (error) {
        if (error instanceof MeetingProviderError && error.message.includes('refused')) {
          throw new AttendanceUnavailableError(
            'Microsoft Teams would not share attendance. The app registration needs the OnlineMeetingArtifact.Read.All application permission, with admin consent.',
          );
        }
        throw error;
      }
    };
    const listed = list((await get(reports))?.value);
    if (!listed.length) {
      throw new AttendanceUnavailableError(
        'Microsoft Teams has no attendance report for this meeting yet. It appears a few minutes after the meeting ends.',
      );
    }
    const stretches: CallAttendance[] = [];
    for (const report of listed) {
      const reportId = string(record(report).id);
      if (!reportId) continue;
      let url: string | null = `${reports}/${encodeURIComponent(reportId)}/attendanceRecords`;
      for (let page = 0; url && page < MAX_PAGES; page += 1) {
        const reply = await get(url);
        for (const item of list(reply?.value)) {
          const person = record(item);
          for (const interval of list(person.attendanceIntervals)) {
            const join = instant(record(interval).joinDateTime);
            const leave = instant(record(interval).leaveDateTime);
            if (!join || !leave) continue;
            stretches.push({
              email: string(person.emailAddress),
              name: string(record(person.identity).displayName),
              join,
              leave,
            });
          }
        }
        // Only ever follow a link back to Graph: the token goes with it.
        const more = string(reply?.['@odata.nextLink']);
        url = more.startsWith(`${GRAPH}/`) ? more : null;
      }
    }
    return stretches;
  }

  async cancel(id: string): Promise<void> {
    const token = await this.token();
    await call(
      SERVICE,
      `${this.meetings}/${encodeURIComponent(id)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      { allowMissing: true },
    );
  }
}
