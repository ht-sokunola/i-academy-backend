import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { ADMIN_ROLES, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { stillActive } from '../../common/errors/in-use';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { SecretBox } from '../../common/utils/crypto.util';
import { newId } from '../../common/utils/id.util';
import type { SecurityConfig } from '../../config/configuration';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { Role, StudentStatus } from '../../generated/prisma/enums';
import { pagination } from '../../common/dto/pagination.dto';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import type { MeetingStatus } from './meetings.dto';
import type {
  AttendanceSessionDto,
  MeetingDto,
  MeetingProviderSettingsDto,
  MeetingProvidersDto,
  MyAttendanceDto,
  ParticipantAttendanceDto,
  SavedAttendanceSettingsDto,
} from './meetings.responses';
import type {
  AddParticipantDto,
  AttendanceOverviewQueryDto,
  AttendanceSettingsDto,
  CreateMeetingDto,
  ListMeetingsQueryDto,
  MarkAttendanceQueryDto,
  ProviderSettingsDto,
  UpdateMeetingDto,
} from './meetings.dto';
import {
  attendanceRate,
  belowCourseMinimum,
  countedPlace,
  DEFAULT_AT_RISK_MIN_ASSESSMENT_PASS_PERCENTAGE,
  DEFAULT_AT_RISK_MIN_MARKED_SESSIONS,
  DEFAULT_COURSE_MIN_ATTENDANCE_PERCENTAGE,
  GLOBAL_ATTENDANCE_SCOPE,
} from './meeting-attendance.service';
import { Actor, MeetingMailer } from './meeting-mailer.service';
import {
  AttendanceUnavailableError,
  CallAttendance,
  MEETING_PROVIDERS,
  MeetingProvider,
  MeetingProviderError,
  MeetingProviderName,
  ProviderCredentials,
} from './providers/meeting-provider';
import { MeetingProviderFactory } from './providers/meeting-provider.factory';

const withPeople = { participants: true } satisfies Prisma.MeetingInclude;
type MeetingRow = Prisma.MeetingGetPayload<{ include: typeof withPeople }>;
type ParticipantRow = MeetingRow['participants'][number];
type Scope = 'all' | 'mine' | 'upcoming';

const GLOBAL = GLOBAL_ATTENDANCE_SCOPE;
const COLUMN = { zoom: 'zoom', google_meet: 'googleMeet' } as const;
const LABEL = { zoom: 'Zoom', google_meet: 'Google Meet' } as const;
/** The parts of each provider's setup that are safe to show back to an admin. */
const VISIBLE: { [N in MeetingProviderName]: (keyof ProviderCredentials[N])[] } = {
  zoom: ['account_id', 'client_id'],
  google_meet: ['client_email', 'organizer_email'],
};

export const DEFAULT_ATTENDANCE_SETTINGS = {
  min_attendance_duration_seconds: 300,
  /** The share of ONE session someone must stay for to count as present at it. */
  min_attendance_percentage: 50,
  /**
   * The share of their marked sessions a student must attend across the course. Below it they
   * are listed as below the minimum. Academy-wide: a meeting cannot override it.
   */
  course_min_attendance_percentage: DEFAULT_COURSE_MIN_ATTENDANCE_PERCENTAGE,
  /**
   * How many marked sessions a student needs before attendance can list them as below the
   * minimum or at risk. Academy-wide.
   */
  at_risk_min_marked_sessions: DEFAULT_AT_RISK_MIN_MARKED_SESSIONS,
  /**
   * The share of their concluded assessments a student must have passed; below it they are at
   * risk. Academy-wide, and kept here because it is the other half of the at-risk definition.
   */
  at_risk_min_assessment_pass_percentage: DEFAULT_AT_RISK_MIN_ASSESSMENT_PASS_PERCENTAGE,
  late_join_threshold_minutes: 10,
  early_leave_threshold_minutes: 10,
  grace_period_minutes: 5,
  count_multiple_intervals: true,
  absent_minimum_seconds: 60,
  fully_attended_threshold_percentage: 80,
  auto_sync_attendance: false,
  excused_absence_enabled: false,
  attendance_weight: 0,
};
type AttendanceSettings = typeof DEFAULT_ATTENDANCE_SETTINGS;

const NAME = { firstName: true, lastName: true } as const;
const fullName = (profile?: { firstName: string; lastName: string } | null) =>
  [profile?.firstName, profile?.lastName].filter(Boolean).join(' ').trim();

const notFound = () => DomainError.notFound('Meeting not found');
const isAdmin = (user: AuthenticatedUser) => ADMIN_ROLES.includes(user.role);
const minutes = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The rules every meeting time obeys, when it is first set and when it is moved. */
function checkTimes(start: Date, end: Date, timezone: string, now: Date): void {
  if (end <= start) throw DomainError.validation('end_time', 'The end must be after the start.');
  if (end <= now) throw DomainError.validation('start_time', 'Choose a time that has not passed.');
  if (minutes(start, end) > 720) {
    throw DomainError.validation('end_time', 'A meeting can be at most 12 hours long.');
  }
  if (!isTimeZone(timezone)) throw DomainError.validation('timezone', 'Unknown time zone.');
}

/** Turns the portal's loosely typed attendee list into unique, valid emails. */
function readAttendees(raw: unknown[] | undefined): { email: string; name: string | null }[] {
  const seen = new Map<string, string | null>();
  for (const item of raw ?? []) {
    const record =
      typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
    const email = (typeof item === 'string' ? item : record.email)?.toString().trim().toLowerCase();
    if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    const name = typeof record.name === 'string' ? record.name.trim().slice(0, 200) : null;
    if (!seen.has(email)) seen.set(email, name || null);
  }
  return [...seen].map(([email, name]) => ({ email, name }));
}

const SORT: Record<
  NonNullable<ListMeetingsQueryDto['sort']>,
  (order: SortOrder) => Prisma.MeetingOrderByWithRelationInput
> = {
  title: (title) => ({ title }),
  start_time: (startTime) => ({ startTime }),
  organizer_name: (organizerName) => ({ organizerName }),
  participants: (_count) => ({ participants: { _count } }),
};

@Injectable()
export class MeetingsService extends PrismaRepository {
  private readonly box: SecretBox;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly providers: MeetingProviderFactory,
    private readonly mailer: MeetingMailer,
    config: ConfigService,
  ) {
    super(txHost);
    const security = config.getOrThrow<SecurityConfig>('security');
    this.box = new SecretBox(security.encryptionKey, security.previousEncryptionKeys);
  }

  // ── Provider setup ─────────────────────────────────────────────────────────

  private open<N extends MeetingProviderName>(
    sealed: string | null,
  ): ProviderCredentials[N] | null {
    return sealed ? (JSON.parse(this.box.open(sealed)) as ProviderCredentials[N]) : null;
  }

  /** The chosen provider and what is set up for each one. Secrets are never returned. */
  async providerSettings(): Promise<MeetingProviderSettingsDto> {
    const row = await this.db.meetingProviderSetting.findUnique({ where: { id: 1 } });
    const states = Object.fromEntries(
      MEETING_PROVIDERS.map((name) => {
        const saved = this.open(row?.[COLUMN[name]] ?? null) as Record<string, string> | null;
        const shown = Object.fromEntries(
          (VISIBLE[name] as string[]).map((key) => [key, saved?.[key] ?? '']),
        );
        return [name, { label: LABEL[name], configured: saved !== null, ...shown }];
      }),
    );
    return {
      provider: (row?.provider as MeetingProviderName | undefined) ?? 'none',
      providers: states as unknown as MeetingProvidersDto,
      updated_at: row?.updatedAt.toISOString() ?? null,
    };
  }

  /**
   * Chooses the provider, saving any credentials sent. They are checked against the provider
   * first, so a setup that cannot create meetings is never saved as the active one.
   */
  async saveProviderSettings(dto: ProviderSettingsDto, user: AuthenticatedUser) {
    const row = await this.db.meetingProviderSetting.findUnique({ where: { id: 1 } });
    const chosen = dto[dto.provider] ?? this.open(row?.[COLUMN[dto.provider]] ?? null);
    if (!chosen) {
      throw DomainError.validation(
        dto.provider,
        `Enter the ${LABEL[dto.provider]} credentials to use it for meetings.`,
      );
    }
    await this.guard(() => this.providers.build(dto.provider, chosen).verify());

    const sealed: Partial<Record<(typeof COLUMN)[MeetingProviderName], string>> = {};
    for (const name of MEETING_PROVIDERS) {
      const sent = dto[name];
      if (sent) sealed[COLUMN[name]] = this.box.seal(JSON.stringify(sent));
    }
    const data = {
      provider: dto.provider,
      ...sealed,
      updatedById: user.id,
      updatedAt: this.clock.now(),
    };
    await this.db.meetingProviderSetting.upsert({
      where: { id: 1 },
      create: { id: 1, ...data },
      update: data,
    });
    return this.providerSettings();
  }

  /** Checks the active provider's saved credentials still work. */
  async testProvider() {
    const { name, client } = await this.activeProvider();
    await this.guard(() => client.verify());
    return { provider: name, ok: true };
  }

  private async activeProvider(): Promise<{ name: MeetingProviderName; client: MeetingProvider }> {
    const row = await this.db.meetingProviderSetting.findUnique({ where: { id: 1 } });
    const name = MEETING_PROVIDERS.find((candidate) => candidate === row?.provider);
    const credentials = name ? this.open(row?.[COLUMN[name]] ?? null) : null;
    if (!name || !credentials) {
      throw DomainError.unprocessable(
        ErrorCode.MEETING_PROVIDER_NOT_SET,
        'No meeting provider is set up yet. The super admin can choose Zoom or Google Meet in meeting settings.',
      );
    }
    return { name, client: this.providers.build(name, credentials) };
  }

  /** The client for the provider a meeting was created on, even after the choice changed. */
  private async providerOf(meeting: { provider: string }): Promise<MeetingProvider | null> {
    const name = MEETING_PROVIDERS.find((candidate) => candidate === meeting.provider);
    if (!name) return null;
    const row = await this.db.meetingProviderSetting.findUnique({ where: { id: 1 } });
    const credentials = this.open(row?.[COLUMN[name]] ?? null);
    return credentials ? this.providers.build(name, credentials) : null;
  }

  private async guard<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof AttendanceUnavailableError) {
        throw DomainError.unprocessable(ErrorCode.SERVICE_UNAVAILABLE, error.message);
      }
      if (error instanceof MeetingProviderError) {
        throw DomainError.unprocessable(ErrorCode.MEETING_PROVIDER_FAILED, error.message);
      }
      throw error;
    }
  }

  // ── Who may see what ───────────────────────────────────────────────────────

  private async visibleTo(user: AuthenticatedUser): Promise<Prisma.MeetingWhereInput> {
    if (isAdmin(user)) return {};
    const involved: Prisma.MeetingWhereInput[] = [
      { organizerId: user.id },
      { participants: { some: { userId: user.id } } },
    ];
    if (user.role === Role.STUDENT) {
      const student = await this.db.student.findUnique({
        where: { userId: user.id },
        select: { cohortId: true, trackId: true },
      });
      if (student?.cohortId) {
        involved.push({
          cohortId: student.cohortId,
          OR: [{ trackId: null }, ...(student.trackId ? [{ trackId: student.trackId }] : [])],
        });
      }
    } else {
      const tutor = await this.db.tutor.findUnique({
        where: { userId: user.id },
        select: { tracks: { select: { trackId: true } } },
      });
      const trackIds = tutor?.tracks.map((track) => track.trackId) ?? [];
      if (trackIds.length) involved.push({ trackId: { in: trackIds } });
    }
    return { OR: involved };
  }

  private async find(id: string, user: AuthenticatedUser): Promise<MeetingRow> {
    const meeting = await this.db.meeting.findFirst({
      where: { id, AND: [await this.visibleTo(user)] },
      include: withPeople,
    });
    if (!meeting) throw notFound();
    return meeting;
  }

  /** Changing a meeting is for admins and the person who organised it. */
  private async findOwned(id: string, user: AuthenticatedUser): Promise<MeetingRow> {
    const meeting = await this.find(id, user);
    if (!isAdmin(user) && meeting.organizerId !== user.id) throw DomainError.forbidden();
    return meeting;
  }

  // ── Presenting ─────────────────────────────────────────────────────────────

  private statusOf(meeting: { status: string; startTime: Date; endTime: Date }): MeetingStatus {
    if (meeting.status === 'cancelled') return 'cancelled';
    const now = this.clock.now();
    if (now < meeting.startTime) return 'scheduled';
    return now < meeting.endTime ? 'in_progress' : 'completed';
  }

  private present(
    meeting: MeetingRow,
    user: AuthenticatedUser,
    withParticipants = true,
  ): MeetingDto {
    const runs = isAdmin(user) || meeting.organizerId === user.id;
    return {
      id: meeting.id,
      title: meeting.title,
      description: meeting.description,
      meeting_type: meeting.meetingType,
      status: this.statusOf(meeting),
      start_time: meeting.startTime.toISOString(),
      end_time: meeting.endTime.toISOString(),
      timezone: meeting.timezone,
      duration_minutes: minutes(meeting.startTime, meeting.endTime),
      provider: meeting.provider,
      join_url: meeting.joinUrl,
      join_web_url: meeting.joinUrl,
      // Starting the call as host is for whoever runs the meeting; everyone needs the passcode to join.
      host_url: runs ? meeting.hostUrl : null,
      passcode: meeting.passcode,
      dial_in_url: '',
      conference_id: '',
      organizer_id: meeting.organizerId,
      organizer_email: meeting.organizerEmail,
      organizer_name: meeting.organizerName,
      cohort_id: meeting.cohortId,
      track_id: meeting.trackId,
      is_recording_enabled: meeting.isRecordingEnabled,
      participants: withParticipants && runs ? meeting.participants.map(presentParticipant) : [],
      // A student's own mark for this meeting, and only theirs: nobody else's is in the body.
      // Null for staff, and for someone who can see the meeting but was not invited to it.
      my_attendance: STAFF_ROLES.includes(user.role) ? null : ownAttendance(meeting, user),
      participant_count: meeting.participants.length,
      created_at: meeting.createdAt.toISOString(),
      updated_at: meeting.updatedAt.toISOString(),
      cancelled_at: meeting.cancelledAt?.toISOString() ?? null,
      cancellation_reason: meeting.cancellationReason,
    };
  }

  // ── Listing ────────────────────────────────────────────────────────────────

  async list(
    query: ListMeetingsQueryDto,
    user: AuthenticatedUser,
    scope: Scope,
    cohortId?: string,
  ) {
    const now = this.clock.now();
    const filters: Prisma.MeetingWhereInput[] = [await this.visibleTo(user)];
    if (scope === 'mine') {
      filters.push({
        OR: [{ organizerId: user.id }, { participants: { some: { userId: user.id } } }],
      });
    }
    if (scope === 'upcoming') filters.push({ status: 'scheduled', endTime: { gt: now } });
    const cohort = cohortId ?? query.cohort_id;
    if (cohort) filters.push({ cohortId: cohort });
    if (query.search) filters.push({ title: { contains: query.search, mode: 'insensitive' } });
    if (query.status === 'cancelled') filters.push({ status: 'cancelled' });
    if (query.status === 'scheduled') filters.push({ status: 'scheduled', startTime: { gt: now } });
    if (query.status === 'in_progress') {
      filters.push({ status: 'scheduled', startTime: { lte: now }, endTime: { gt: now } });
    }
    if (query.status === 'completed') filters.push({ status: 'scheduled', endTime: { lte: now } });

    const where = { AND: filters };
    const [rows, total] = await Promise.all([
      this.db.meeting.findMany({
        where,
        include: withPeople,
        orderBy: sortedBy(query, SORT, [
          { startTime: scope === 'upcoming' ? 'asc' : 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.meeting.count({ where }),
    ]);
    const withParticipants = query.include_participant === 'true';
    return {
      meetings: rows.map((row) => this.present(row, user, withParticipants)),
      total,
      skip: query.skip,
      limit: query.limit,
      has_more: query.skip + rows.length < total,
    };
  }

  async get(id: string, user: AuthenticatedUser) {
    return this.present(await this.find(id, user), user);
  }

  // ── Creating and changing ──────────────────────────────────────────────────

  async create(dto: CreateMeetingDto, user: AuthenticatedUser, adhoc: boolean) {
    const now = this.clock.now();
    const start = adhoc || !dto.start_time ? now : new Date(dto.start_time);
    const end =
      dto.end_time && !adhoc
        ? new Date(dto.end_time)
        : new Date(start.getTime() + (dto.duration_minutes ?? 60) * 60_000);
    if (!adhoc && !dto.start_time)
      throw DomainError.validation('start_time', 'Choose when it starts.');
    const timezone = dto.timezone ?? 'UTC';
    checkTimes(start, end, timezone, now);

    if (dto.track_id && !dto.cohort_id) {
      throw DomainError.validation('cohort_id', 'Choose the cohort the track belongs to.');
    }
    if (dto.cohort_id) {
      const cohort = await this.db.cohort.findUnique({
        where: { id: dto.cohort_id },
        select: { tracks: { select: { trackId: true } } },
      });
      if (!cohort) throw DomainError.validation('cohort_id', 'Cohort not found.');
      if (dto.track_id && !cohort.tracks.some((track) => track.trackId === dto.track_id)) {
        throw DomainError.validation('track_id', 'That track is not part of the cohort.');
      }
    }
    // A trainer or tutor may only call in the tracks they teach.
    if (!isAdmin(user) && dto.cohort_id) {
      const tutor = await this.db.tutor.findUnique({
        where: { userId: user.id },
        select: { tracks: { select: { trackId: true } } },
      });
      const teaches = tutor?.tracks.map((track) => track.trackId) ?? [];
      if (!dto.track_id || !teaches.includes(dto.track_id)) {
        throw DomainError.forbidden('Choose one of the tracks you teach.');
      }
    }

    const organizer = await this.db.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { email: true, profile: { select: NAME } },
    });
    const organizerName = fullName(organizer.profile) || organizer.email;
    const students = dto.cohort_id
      ? await this.db.student.findMany({
          where: {
            cohortId: dto.cohort_id,
            status: StudentStatus.ENROLLED,
            ...(dto.track_id && { trackId: dto.track_id }),
          },
          select: {
            userId: true,
            user: { select: { email: true, profile: { select: NAME } } },
          },
        })
      : [];

    const people = new Map<string, Omit<ParticipantRow, 'meetingId'>>();
    const add = (
      email: string,
      userId: string | null,
      name: string | null,
      role: string,
      named = false,
    ) => {
      const key = email.toLowerCase();
      const invited = people.get(key);
      if (invited) invited.named ||= named;
      else {
        people.set(key, {
          email: key,
          userId,
          name,
          role,
          named,
          attended: null,
          joinTime: null,
          leaveTime: null,
        });
      }
    };
    add(organizer.email, user.id, organizerName, 'organizer');
    for (const student of students) {
      add(student.user.email, student.userId, fullName(student.user.profile) || null, 'attendee');
    }
    for (const attendee of readAttendees(dto.attendees))
      add(attendee.email, null, attendee.name, 'attendee', true);

    // The call is created first: a meeting row without a working link is worse than none.
    const { name: provider, client } = await this.activeProvider();
    const created = await this.guard(() =>
      client.create({
        title: dto.title,
        description: dto.description ?? '',
        start,
        end,
        timezone,
        joinBeforeHost: dto.join_before_host ?? false,
        record: dto.is_recording_enabled ?? false,
      }),
    );

    const id = newId();
    try {
      const meeting = await this.db.meeting.create({
        data: {
          id,
          title: dto.title,
          description: dto.description ?? '',
          meetingType: adhoc ? 'adhoc' : 'scheduled',
          status: 'scheduled',
          startTime: start,
          endTime: end,
          timezone,
          provider,
          providerMeetingId: created.id,
          joinUrl: created.joinUrl,
          hostUrl: created.hostUrl ?? null,
          passcode: created.passcode ?? null,
          cohortId: dto.cohort_id ?? null,
          trackId: dto.track_id ?? null,
          organizerId: user.id,
          organizerEmail: organizer.email,
          organizerName,
          isRecordingEnabled: dto.is_recording_enabled ?? false,
          joinBeforeHost: dto.join_before_host ?? false,
          createdAt: now,
          updatedAt: now,
          participants: { create: [...people.values()] },
        },
        include: withPeople,
      });
      this.mailer.scheduled(meeting, { id: user.id, email: organizer.email, name: organizerName });
      return this.present(meeting, user);
    } catch (error) {
      // Do not leave a call nobody can find on the provider.
      await client.cancel(created.id).catch(() => undefined);
      throw error;
    }
  }

  private async actor(user: AuthenticatedUser): Promise<Actor> {
    const account = await this.db.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { email: true, profile: { select: NAME } },
    });
    return { id: user.id, email: account.email, name: fullName(account.profile) || account.email };
  }

  /**
   * Renames a meeting, or moves it. A new time is put to the provider the call was made on
   * first: if that refuses, nothing here changes.
   */
  async update(id: string, dto: UpdateMeetingDto, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    if (meeting.status === 'cancelled') throw cancelled();
    const now = this.clock.now();

    const start = dto.start_time ? new Date(dto.start_time) : meeting.startTime;
    // A new start alone keeps the meeting the length it was.
    const end = dto.end_time
      ? new Date(dto.end_time)
      : new Date(start.getTime() + meeting.endTime.getTime() - meeting.startTime.getTime());
    const timezone = dto.timezone ?? meeting.timezone;
    const moved =
      start.getTime() !== meeting.startTime.getTime() ||
      end.getTime() !== meeting.endTime.getTime() ||
      timezone !== meeting.timezone;
    if (moved) {
      if (now >= meeting.startTime) {
        throw DomainError.validation(
          'start_time',
          'A meeting that has already started cannot be rescheduled.',
        );
      }
      checkTimes(start, end, timezone, now);
      const client = await this.providerOf(meeting);
      if (!client) {
        throw DomainError.unprocessable(
          ErrorCode.MEETING_PROVIDER_NOT_SET,
          `This meeting was made on ${labelOf(meeting.provider)}, which is no longer set up, so it cannot be rescheduled.`,
        );
      }
      await this.guard(() => client.update(meeting.providerMeetingId, { start, end, timezone }));
    }

    const updated = await this.db.meeting.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(moved && { startTime: start, endTime: end, timezone }),
        updatedAt: now,
      },
      include: withPeople,
    });
    if (moved) this.mailer.rescheduled(updated, await this.actor(user), meeting);
    return this.present(updated, user);
  }

  /** Cancels on the provider too. A meeting already cancelled is returned as it is. */
  async cancel(id: string, user: AuthenticatedUser, reason?: string) {
    const meeting = await this.findOwned(id, user);
    if (meeting.status === 'cancelled') return this.present(meeting, user);
    const client = await this.providerOf(meeting);
    if (client) await this.guard(() => client.cancel(meeting.providerMeetingId));
    const now = this.clock.now();
    const updated = await this.db.meeting.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancellationReason: reason ?? null,
        updatedAt: now,
      },
      include: withPeople,
    });
    // Nobody needs telling that a meeting which is already over will not happen.
    if (now < meeting.endTime) {
      this.mailer.cancelled(updated, await this.actor(user), reason ?? null);
    }
    return this.present(updated, user);
  }

  /** Deletes a cancelled meeting. One that took place is part of people's attendance. */
  @Transactional()
  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    const meeting = await this.findOwned(id, user);
    if (meeting.status !== 'cancelled') {
      throw stillActive('Only a cancelled session can be deleted.');
    }
    if (meeting.participants.some((person) => person.attended !== null)) {
      throw stillActive('This session has attendance recorded, so it is kept.');
    }
    await this.db.meetingAttendanceSetting.deleteMany({ where: { scopeKey: id } });
    await this.db.meeting.delete({ where: { id } });
  }

  // ── Participants ───────────────────────────────────────────────────────────

  async participants(id: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    return meeting.participants.map(({ email, name, role }) => ({ email, name: name ?? '', role }));
  }

  async addParticipant(id: string, dto: AddParticipantDto, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    if (meeting.status === 'cancelled') throw cancelled();
    if (meeting.participants.some((person) => person.email === dto.email)) {
      throw DomainError.conflict(ErrorCode.CONFLICT, 'That person is already invited.', 'email');
    }
    const account = await this.db.user.findFirst({
      where: { email: { equals: dto.email, mode: 'insensitive' } },
      select: { id: true, profile: { select: NAME } },
    });
    const known = fullName(account?.profile);
    await this.db.meetingParticipant.create({
      data: {
        meetingId: id,
        email: dto.email,
        userId: account?.id ?? null,
        name: dto.name || known || null,
        role: 'attendee',
        named: true,
      },
    });
    return this.get(id, user);
  }

  async removeParticipant(id: string, email: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    const person = meeting.participants.find((entry) => entry.email === email.toLowerCase());
    if (!person) throw DomainError.notFound('Participant not found');
    if (person.role === 'organizer') {
      throw DomainError.validation('email', 'The organiser cannot be removed.');
    }
    await this.db.meetingParticipant.delete({
      where: { meetingId_email: { meetingId: id, email: person.email } },
    });
    return this.get(id, user);
  }

  // ── Attendance ─────────────────────────────────────────────────────────────

  async attendance(id: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    const invited = invitedTo(meeting);
    const attended = invited.filter((person) => person.attended).length;
    return {
      meeting_id: meeting.id,
      meeting_title: meeting.title,
      meeting_start_time: meeting.startTime.toISOString(),
      meeting_end_time: meeting.endTime.toISOString(),
      meeting_duration_minutes: minutes(meeting.startTime, meeting.endTime),
      total_participant_count: invited.length,
      attended_count: attended,
      attendance_rate: rateOf(attended, invited.length) ?? 0,
      synced_at: null,
      sync_status: 'manual',
      records: invited.map(presentParticipant),
    };
  }

  async attendanceSummary(id: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    const settings = await this.effectiveSettings(id);
    const length = minutes(meeting.startTime, meeting.endTime) || 1;
    const invited = invitedTo(meeting);
    const present = invited.filter((person) => person.attended);
    const stayed = present.map((person) =>
      person.joinTime && person.leaveTime ? minutes(person.joinTime, person.leaveTime) : length,
    );
    const average = stayed.length
      ? stayed.reduce((sum, value) => sum + value, 0) / stayed.length
      : 0;
    const full = stayed.filter(
      (value) => (value / length) * 100 >= settings.fully_attended_threshold_percentage,
    ).length;
    return {
      meeting_id: meeting.id,
      total_invited: invited.length,
      total_attended: present.length,
      attendance_rate: rateOf(present.length, invited.length) ?? 0,
      average_attendance_minutes: Math.round(average),
      average_attendance_percentage: Math.min(100, Math.round((average / length) * 100)),
      fully_attended_count: full,
      partially_attended_count: present.length - full,
      absent_count: invited.length - present.length,
    };
  }

  /**
   * Attendance across every meeting the caller may see: the figures for the page's tiles, the
   * students whose attendance is below the minimum, and the sessions themselves, a page at a
   * time. Cancelled meetings are left out. It reads the verdicts already saved on each
   * participant (by hand, or judged from times); nothing is judged again here.
   *
   * `cohort_id` narrows everything. `search`, `state` and `period` narrow only the list.
   */
  async attendanceOverview(query: AttendanceOverviewQueryDto, user: AuthenticatedUser) {
    const now = this.clock.now();
    const scope: Prisma.MeetingWhereInput[] = [
      await this.visibleTo(user),
      { status: { not: 'cancelled' } },
    ];
    if (query.cohort_id) scope.push({ cohortId: query.cohort_id });
    const ended: Prisma.MeetingWhereInput = { AND: [...scope, { endTime: { lte: now } }] };

    // "Today" is each meeting's own calendar day, on the clock of its time zone.
    const nearby = await this.db.meeting.findMany({
      where: {
        AND: [
          ...scope,
          { startTime: { gte: new Date(now.getTime() - DAY), lte: new Date(now.getTime() + DAY) } },
        ],
      },
      select: { id: true, startTime: true, timezone: true },
    });
    const today = nearby
      .filter(
        (meeting) => dayIn(meeting.startTime, meeting.timezone) === dayIn(now, meeting.timezone),
      )
      .map((meeting) => meeting.id);

    const filters = [...scope];
    if (query.search) filters.push({ title: { contains: query.search, mode: 'insensitive' } });
    if (query.state === 'upcoming') filters.push({ startTime: { gt: now } });
    if (query.state === 'in_progress') {
      filters.push({ startTime: { lte: now }, endTime: { gt: now } });
    }
    if (query.state === 'needs_entry') {
      filters.push({ endTime: { lte: now }, participants: { some: UNMARKED } });
    }
    if (query.state === 'recorded') {
      filters.push({ endTime: { lte: now }, participants: { none: UNMARKED } });
    }
    if (query.period === 'today') filters.push({ id: { in: today } });
    if (query.period === 'week')
      filters.push({ startTime: { gte: new Date(now.getTime() - 7 * DAY) } });
    const where = { AND: filters };

    const [rows, total, needingEntry, marks, inScope, settings] = await Promise.all([
      this.db.meeting.findMany({
        where,
        include: withPeople,
        orderBy: [{ startTime: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.db.meeting.count({ where }),
      this.db.meeting.count({ where: { AND: [ended, { participants: { some: UNMARKED } }] } }),
      // One row per person and verdict, over meetings that have ended.
      this.db.meetingParticipant.groupBy({
        by: ['userId', 'attended'],
        where: { AND: [countedPlace(now), { meeting: { AND: scope } }] },
        _count: { _all: true },
      }),
      this.db.meeting.findMany({
        where: { AND: [...scope, { cohortId: { not: null } }] },
        distinct: ['cohortId'],
        select: { cohortId: true },
      }),
      this.effectiveSettings(),
    ]);

    let marked = 0;
    let attended = 0;
    const perPerson = new Map<string, { marked: number; attended: number }>();
    for (const row of marks) {
      const count = row._count._all;
      marked += count;
      if (row.attended) attended += count;
      if (!row.userId) continue;
      const tally = perPerson.get(row.userId) ?? { marked: 0, attended: 0 };
      tally.marked += count;
      if (row.attended) tally.attended += count;
      perPerson.set(row.userId, tally);
    }

    // The course-level minimum: someone is below it when they attended a smaller share of the
    // sessions they have a verdict for. Not `min_attendance_percentage`, which is how much of
    // one session someone must stay for.
    // The check itself is the at-risk list's (`belowCourseMinimum`): enough marked sessions to
    // judge by, then the rounded rate against the minimum. Enrolled students only, as there.
    const threshold = settings.course_min_attendance_percentage;
    const minMarked = settings.at_risk_min_marked_sessions;
    const below = [...perPerson].filter(([, tally]) =>
      belowCourseMinimum(tally, { courseMinimum: threshold, minMarkedSessions: minMarked }),
    );
    const students = below.length
      ? await this.db.student.findMany({
          where: {
            userId: { in: below.map(([userId]) => userId) },
            status: StudentStatus.ENROLLED,
          },
          select: {
            id: true,
            userId: true,
            cohortId: true,
            cohort: { select: { name: true } },
            user: { select: { email: true, profile: { select: NAME } } },
          },
        })
      : [];
    const atRisk = students
      .map((student) => {
        const tally = perPerson.get(student.userId)!;
        return {
          student_id: student.id,
          user_id: student.userId,
          first_name: student.user.profile?.firstName ?? null,
          last_name: student.user.profile?.lastName ?? null,
          email: student.user.email,
          cohort_id: student.cohortId,
          cohort_name: student.cohort?.name ?? null,
          sessions_counted: tally.marked,
          sessions_attended: tally.attended,
          attendance_rate: rateOf(tally.attended, tally.marked) ?? 0,
          last_attended_at: null as string | null,
        };
      })
      .sort((a, b) => a.attendance_rate - b.attendance_rate || a.email.localeCompare(b.email));
    const listed = atRisk.slice(0, AT_RISK_LIMIT);
    if (listed.length) {
      const last = await this.db.meetingParticipant.findMany({
        where: {
          userId: { in: listed.map((student) => student.user_id) },
          attended: true,
          meeting: ended,
        },
        select: { userId: true, meeting: { select: { startTime: true } } },
      });
      const latest = new Map<string, Date>();
      for (const row of last) {
        const known = latest.get(row.userId!);
        if (!known || known < row.meeting.startTime) latest.set(row.userId!, row.meeting.startTime);
      }
      for (const student of listed) {
        student.last_attended_at = latest.get(student.user_id)?.toISOString() ?? null;
      }
    }

    const cohortIds = [
      ...new Set([
        ...inScope.map((meeting) => meeting.cohortId),
        ...rows.map((meeting) => meeting.cohortId),
      ]),
    ].filter((id): id is string => id !== null);
    const trackIds = [...new Set(rows.map((meeting) => meeting.trackId))].filter(
      (id): id is string => id !== null,
    );
    const [cohorts, tracks] = await Promise.all([
      cohortIds.length
        ? this.db.cohort.findMany({
            where: { id: { in: cohortIds } },
            select: { id: true, name: true },
            orderBy: { name: 'asc' },
          })
        : [],
      trackIds.length
        ? this.db.track.findMany({
            where: { id: { in: trackIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    const cohortName = new Map(cohorts.map((cohort) => [cohort.id, cohort.name]));
    const trackName = new Map(tracks.map((track) => [track.id, track.name]));

    const sessions = rows.map((meeting): AttendanceSessionDto => {
      const invited = invitedTo(meeting);
      const present = invited.filter((person) => person.attended).length;
      const unmarked = invited.filter((person) => person.attended === null).length;
      const status = this.statusOf(meeting);
      return {
        id: meeting.id,
        title: meeting.title,
        start_time: meeting.startTime.toISOString(),
        end_time: meeting.endTime.toISOString(),
        timezone: meeting.timezone,
        status,
        // What the attendance register needs next, for a meeting that is over.
        state: status === 'completed' ? (unmarked ? 'needs_entry' : 'recorded') : status,
        cohort_id: meeting.cohortId,
        cohort_name: meeting.cohortId ? (cohortName.get(meeting.cohortId) ?? null) : null,
        track_id: meeting.trackId,
        track_name: meeting.trackId ? (trackName.get(meeting.trackId) ?? null) : null,
        organizer_name: meeting.organizerName,
        expected_count: invited.length,
        attended_count: present,
        unmarked_count: unmarked,
        // The same figure the meeting's own attendance gives; nothing to show before it starts.
        attendance_rate: status === 'scheduled' ? null : rateOf(present, invited.length),
        // Attendance is opened and marked by admins and the organiser.
        can_manage: isAdmin(user) || meeting.organizerId === user.id,
      };
    });

    return paged(sessions, pagination(query, total), {
      stats: {
        // Attended out of every place with a verdict, over meetings that have ended.
        overall_attendance_rate: rateOf(attended, marked),
        attended_count: attended,
        marked_count: marked,
        below_threshold_count: atRisk.length,
        sessions_today: today.length,
        sessions_needing_entry: needingEntry,
      },
      at_risk: {
        threshold,
        min_marked_sessions: minMarked,
        count: atRisk.length,
        students: listed,
      },
      cohorts,
    });
  }

  /** Marks one person by hand. Times alone are judged against the attendance rules. */
  async markAttendance(
    id: string,
    email: string,
    query: MarkAttendanceQueryDto,
    user: AuthenticatedUser,
  ) {
    const meeting = await this.findOwned(id, user);
    const person = meeting.participants.find((entry) => entry.email === email.toLowerCase());
    if (!person) throw DomainError.notFound('Participant not found');
    const joinTime = query.joined_at ? new Date(query.joined_at) : person.joinTime;
    const leaveTime = query.left_at ? new Date(query.left_at) : person.leaveTime;
    if (joinTime && leaveTime && leaveTime < joinTime) {
      throw DomainError.validation('left_at', 'They cannot leave before they join.');
    }
    const settings = await this.effectiveSettings(id);
    const attended =
      query.attended ?? judge(meeting, joinTime, leaveTime, settings) ?? person.attended;
    const updated = await this.db.meetingParticipant.update({
      where: { meetingId_email: { meetingId: id, email: person.email } },
      data: { attended, joinTime, leaveTime },
    });
    return presentParticipant(updated);
  }

  /** Re-judges everyone who has join and leave times against the current rules. */
  @Transactional()
  async recompute(id: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    const settings = await this.effectiveSettings(id);
    let recomputed = 0;
    let changed = 0;
    for (const person of meeting.participants) {
      const verdict = judge(meeting, person.joinTime, person.leaveTime, settings);
      if (verdict === null) continue;
      recomputed += 1;
      if (verdict === person.attended) continue;
      changed += 1;
      await this.db.meetingParticipant.update({
        where: { meetingId_email: { meetingId: id, email: person.email } },
        data: { attended: verdict },
      });
    }
    return {
      meeting_id: id,
      recomputed_count: recomputed,
      updated_participants: changed,
      message: `Checked ${recomputed} participant(s); ${changed} changed.`,
    };
  }

  /**
   * Pulls join and leave times from the provider the call was made on, writes them onto the
   * invited people (matched by email) and re-judges attendance. People the provider did not
   * report, or reported without an email, are left as they were for marking by hand.
   */
  async syncAttendance(id: string, user: AuthenticatedUser) {
    const meeting = await this.findOwned(id, user);
    if (meeting.status === 'cancelled') throw cancelled();
    if (this.clock.now() < meeting.startTime) {
      throw DomainError.unprocessable(
        ErrorCode.SERVICE_UNAVAILABLE,
        'This meeting has not started, so there is no attendance to pull yet.',
      );
    }
    const client = await this.providerOf(meeting);
    if (!client) {
      throw DomainError.unprocessable(
        ErrorCode.MEETING_PROVIDER_NOT_SET,
        `This meeting was made on ${labelOf(meeting.provider)}, which is no longer set up. Mark attendance by hand.`,
      );
    }
    const stretches: CallAttendance[] = await this.guard(() =>
      client.attendance(meeting.providerMeetingId),
    );

    // Someone who dropped and rejoined counts from their first join to their last leave.
    const seen = new Map<string, { join: Date; leave: Date }>();
    let unnamed = 0;
    for (const stretch of stretches) {
      const email = stretch.email.toLowerCase();
      if (!email) {
        unnamed += 1;
        continue;
      }
      const known = seen.get(email);
      seen.set(email, {
        join: known && known.join < stretch.join ? known.join : stretch.join,
        leave: known && known.leave > stretch.leave ? known.leave : stretch.leave,
      });
    }
    let matched = 0;
    for (const person of meeting.participants) {
      const times = seen.get(person.email.toLowerCase());
      if (!times) continue;
      matched += 1;
      seen.delete(person.email.toLowerCase());
      await this.db.meetingParticipant.update({
        where: { meetingId_email: { meetingId: id, email: person.email } },
        data: { joinTime: times.join, leaveTime: times.leave },
      });
    }
    const judged = await this.recompute(id, user);
    const unmatched = seen.size + unnamed;
    return {
      ...judged,
      provider: meeting.provider,
      synced_count: matched,
      unmatched_count: unmatched,
      message:
        `Pulled attendance from ${labelOf(meeting.provider)} for ${matched} of ` +
        `${meeting.participants.length} invited.` +
        (unmatched
          ? ` ${unmatched} join(s) could not be matched to an invited email; mark those by hand.`
          : ''),
    };
  }

  // ── Attendance rules ───────────────────────────────────────────────────────

  private async effectiveSettings(meetingId?: string): Promise<AttendanceSettings> {
    const rows = await this.db.meetingAttendanceSetting.findMany({
      where: { scopeKey: { in: meetingId ? [GLOBAL, meetingId] : [GLOBAL] } },
    });
    const pick = (key: string) =>
      (rows.find((row) => row.scopeKey === key)?.values ?? {}) as Partial<AttendanceSettings>;
    const global = { ...DEFAULT_ATTENDANCE_SETTINGS, ...pick(GLOBAL) };
    return {
      ...global,
      ...(meetingId && pick(meetingId)),
      // About the whole course, so always the academy's values, whatever a meeting has saved.
      course_min_attendance_percentage: global.course_min_attendance_percentage,
      at_risk_min_marked_sessions: global.at_risk_min_marked_sessions,
      at_risk_min_assessment_pass_percentage: global.at_risk_min_assessment_pass_percentage,
    };
  }

  private async presentSettings(scopeKey: string): Promise<SavedAttendanceSettingsDto> {
    const isGlobal = scopeKey === GLOBAL;
    const row = await this.db.meetingAttendanceSetting.findUnique({ where: { scopeKey } });
    return {
      ...(await this.effectiveSettings(isGlobal ? undefined : scopeKey)),
      id: scopeKey,
      meeting_id: isGlobal ? null : scopeKey,
      scope_key: scopeKey,
      is_override: !isGlobal && row !== null,
      is_default: row === null,
      created_at: row?.createdAt.toISOString() ?? null,
      updated_at: row?.updatedAt.toISOString() ?? null,
      created_by: row?.createdById ?? null,
    };
  }

  private async saveSettings(
    scopeKey: string,
    dto: AttendanceSettingsDto,
    user: AuthenticatedUser,
  ) {
    const now = this.clock.now();
    const existing = await this.db.meetingAttendanceSetting.findUnique({ where: { scopeKey } });
    // Only the rules that were sent: the DTO carries every other one as undefined, which would
    // otherwise wipe what is already saved.
    const sent = Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined));
    const values: Prisma.InputJsonObject = {
      ...(existing?.values as Prisma.InputJsonObject | undefined),
      ...sent,
    };
    await this.db.meetingAttendanceSetting.upsert({
      where: { scopeKey },
      create: { scopeKey, values, createdById: user.id, createdAt: now, updatedAt: now },
      update: { values, updatedAt: now },
    });
    return this.presentSettings(scopeKey);
  }

  globalSettings() {
    return this.presentSettings(GLOBAL);
  }

  saveGlobalSettings(dto: AttendanceSettingsDto, user: AuthenticatedUser) {
    return this.saveSettings(GLOBAL, dto, user);
  }

  async meetingSettings(id: string, user: AuthenticatedUser) {
    await this.findOwned(id, user);
    return this.presentSettings(id);
  }

  async saveMeetingSettings(id: string, dto: AttendanceSettingsDto, user: AuthenticatedUser) {
    await this.findOwned(id, user);
    for (const rule of ACADEMY_WIDE_RULES) {
      if (dto[rule] !== undefined) {
        throw DomainError.validation(
          rule,
          rule === 'course_min_attendance_percentage'
            ? 'The course minimum is set for the whole academy, not for one meeting.'
            : 'The at-risk rules are set for the whole academy, not for one meeting.',
        );
      }
    }
    return this.saveSettings(id, dto, user);
  }

  async clearMeetingSettings(id: string, user: AuthenticatedUser): Promise<void> {
    await this.findOwned(id, user);
    await this.db.meetingAttendanceSetting.deleteMany({ where: { scopeKey: id } });
  }
}

const DAY = 86_400_000;
/** Rules about the whole course. Only the global settings hold them; a meeting cannot. */
const ACADEMY_WIDE_RULES = [
  'course_min_attendance_percentage',
  'at_risk_min_marked_sessions',
  'at_risk_min_assessment_pass_percentage',
] as const;
/** The most students the overview lists as below the minimum; the count is always the full one. */
const AT_RISK_LIMIT = 100;
/** An invited person nobody has marked yet. */
const UNMARKED = {
  role: { not: 'organizer' },
  attended: null,
} satisfies Prisma.MeetingParticipantWhereInput;

/** Everyone expected at a meeting: the organiser runs it and is not counted. */
const invitedTo = (meeting: { participants: ParticipantRow[] }) =>
  meeting.participants.filter((person) => person.role !== 'organizer');

/** A whole-number percentage; null when there is nothing to divide by. */
const rateOf = attendanceRate;

/** The calendar day of an instant on the clock of a time zone, as "2027-01-20". */
function dayIn(instant: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant);
  } catch {
    return instant.toISOString().slice(0, 10);
  }
}

const labelOf = (provider: string) =>
  LABEL[provider as MeetingProviderName] ?? 'a provider that is not known';

const cancelled = () =>
  DomainError.unprocessable(ErrorCode.MEETING_CANCELLED, 'This meeting was cancelled.');

/** Whether someone counts as present from their times; null when the times are not known. */
function judge(
  meeting: { startTime: Date; endTime: Date },
  joinTime: Date | null,
  leaveTime: Date | null,
  settings: AttendanceSettings,
): boolean | null {
  if (!joinTime || !leaveTime) return null;
  const from = Math.max(joinTime.getTime(), meeting.startTime.getTime());
  const to = Math.min(leaveTime.getTime(), meeting.endTime.getTime());
  const seconds = Math.max(0, (to - from) / 1000);
  const length = Math.max(1, (meeting.endTime.getTime() - meeting.startTime.getTime()) / 1000);
  return (
    seconds >= settings.min_attendance_duration_seconds &&
    (seconds / length) * 100 >= settings.min_attendance_percentage
  );
}

/** The viewer's own place at a meeting, if they have one. */
function ownAttendance(
  meeting: { participants: ParticipantRow[] },
  user: AuthenticatedUser,
): MyAttendanceDto | null {
  const email = user.email.toLowerCase();
  const mine = meeting.participants.find(
    (person) =>
      person.role !== 'organizer' &&
      (person.userId === user.id || person.email.toLowerCase() === email),
  );
  if (!mine) return null;
  return {
    status: mine.attended === null ? 'unmarked' : mine.attended ? 'present' : 'absent',
    attended: mine.attended,
    join_time: mine.joinTime?.toISOString() ?? null,
    leave_time: mine.leaveTime?.toISOString() ?? null,
  };
}

function presentParticipant(person: Omit<ParticipantRow, 'meetingId'>): ParticipantAttendanceDto {
  const stayed =
    person.joinTime && person.leaveTime ? minutes(person.joinTime, person.leaveTime) : null;
  return {
    id: person.email,
    email: person.email,
    name: person.name,
    role: person.role,
    response_status: 'none',
    attended: person.attended ?? false,
    attendance_status:
      person.attended === null ? 'unmarked' : person.attended ? 'present' : 'absent',
    join_time: person.joinTime?.toISOString() ?? null,
    leave_time: person.leaveTime?.toISOString() ?? null,
    duration_minutes: stayed,
  };
}
