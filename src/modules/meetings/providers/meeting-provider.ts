export const MEETING_PROVIDERS = ['zoom', 'google_meet', 'teams'] as const;
export type MeetingProviderName = (typeof MEETING_PROVIDERS)[number];

export interface ZoomCredentials {
  account_id: string;
  client_id: string;
  client_secret: string;
}
export interface GoogleMeetCredentials {
  /** A service account allowed to act for `organizer_email` (domain-wide delegation). */
  client_email: string;
  private_key: string;
  /** The Workspace user whose calendar holds the events. */
  organizer_email: string;
}
export interface TeamsCredentials {
  tenant_id: string;
  client_id: string;
  client_secret: string;
  /** The Entra object id of the user meetings are created for. */
  organizer_user_id: string;
}
export interface ProviderCredentials {
  zoom: ZoomCredentials;
  google_meet: GoogleMeetCredentials;
  teams: TeamsCredentials;
}

export interface NewCall {
  title: string;
  description: string;
  start: Date;
  end: Date;
  timezone: string;
  joinBeforeHost: boolean;
  record: boolean;
}
export interface CreatedCall {
  /** The provider's own id, needed to cancel it. */
  id: string;
  joinUrl: string;
  hostUrl?: string;
  passcode?: string;
}

/** A new time for a call that already exists. */
export interface NewTime {
  start: Date;
  end: Date;
  timezone: string;
}
/**
 * One stretch someone spent in a call, as the provider recorded it. A person who left and came
 * back appears once per stretch; `email` is empty when the provider does not know it.
 */
export interface CallAttendance {
  email: string;
  name: string;
  join: Date;
  leave: Date;
}

/** One video service. Every failure is a `MeetingProviderError`. */
export interface MeetingProvider {
  /** Proves the credentials work, without creating anything. */
  verify(): Promise<void>;
  create(call: NewCall): Promise<CreatedCall>;
  /** Moves the call to a new time. The join link stays the same. */
  update(id: string, time: NewTime): Promise<void>;
  cancel(id: string): Promise<void>;
  /** Who joined and when. Throws `AttendanceUnavailableError` when the provider cannot say. */
  attendance(id: string): Promise<CallAttendance[]>;
}

/** `rejected` means the provider refused the credentials or the request; retrying cannot help. */
export class MeetingProviderError extends Error {
  constructor(
    message: string,
    readonly rejected: boolean,
  ) {
    super(message);
  }
}

/** The provider has no attendance to give for this call (not held yet, or not supported). */
export class AttendanceUnavailableError extends MeetingProviderError {
  constructor(message: string) {
    super(message, true);
  }
}

/** A provider's timestamp as a date, or null when it is missing or unreadable. */
export function instant(value: unknown): Date | null {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const TIMEOUT_MS = 20_000;

/**
 * The provider's own reason for refusing an API call (Zoom `message`, Google and Graph
 * `error.message`), so staff can act on it, e.g. a missing scope. Only read for calls made
 * with an access token, never for a sign-in, whose replies can echo credentials.
 */
async function refusal(response: Response): Promise<string> {
  const body = record(await response.json().catch(() => null));
  const reason = string(body.message) || string(record(body.error).message);
  return reason.replace(/\s+/g, ' ').slice(0, 300);
}

/**
 * Calls a provider and returns the parsed JSON reply (or `null` for an empty one). A sign-in
 * reply never reaches the error message: it can echo credentials.
 */
export async function call(
  service: string,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  { allowMissing = false, signIn = false } = {},
): Promise<Record<string, unknown> | null> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new MeetingProviderError(`${service} could not be reached.`, false);
  }
  if (allowMissing && response.status === 404) return null;
  // A sign-in refused for any client-side reason means the credentials are wrong.
  if (signIn && response.status >= 400 && response.status < 500 && response.status !== 429) {
    throw new MeetingProviderError(
      `${service} did not accept these credentials. Check them and try again.`,
      true,
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new MeetingProviderError(`${service} refused the saved credentials.`, true);
  }
  if (!response.ok) {
    const reason = await refusal(response);
    throw new MeetingProviderError(
      `${service} rejected the request (${response.status})${reason ? `: ${reason}` : '.'}`,
      response.status < 500 && response.status !== 429,
    );
  }
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new MeetingProviderError(`${service} sent an unreadable reply.`, false);
  }
}

export function text(reply: Record<string, unknown> | null, key: string, service: string): string {
  const value = reply?.[key];
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number') return String(value);
  throw new MeetingProviderError(`${service} sent a reply without "${key}".`, false);
}

export const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
export const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
export const JSON_BODY = { 'Content-Type': 'application/json' };
