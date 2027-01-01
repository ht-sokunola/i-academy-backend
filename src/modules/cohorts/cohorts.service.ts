import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { pagination } from '../../common/dto/pagination.dto';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { assertUnused, stillActive } from '../../common/errors/in-use';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { AssessmentDistributionStatus, CohortStatus, Role } from '../../generated/prisma/enums';
import { AssessmentProvisioningService } from '../assessments/assessment-provisioning.service';
import { StudentSummaryService } from '../students/student-summary.service';
import {
  applicationSpan,
  CohortDates,
  overlaps,
  runSpan,
  sameSpan,
  startOfDay,
  applicationsCloseAt,
} from './cohort-dates';
import type {
  CohortDto,
  CohortTutorDto,
  CreateCohortDto,
  ListCohortsQueryDto,
  ListCohortStudentsQueryDto,
  UpdateCohortDto,
} from './cohorts.dto';

const include = {
  applicationForm: { select: { id: true, name: true, isActive: true } },
  tracks: {
    orderBy: { assignedAt: 'asc' },
    select: {
      track: {
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          tutors: {
            select: {
              role: true,
              tutor: {
                select: {
                  id: true,
                  user: {
                    select: {
                      id: true,
                      email: true,
                      profile: { select: { firstName: true, lastName: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  _count: { select: { applications: true, students: true } },
} satisfies Prisma.CohortInclude;

type CohortRow = Prisma.CohortGetPayload<{ include: typeof include }>;

/** What must hold while a cohort takes applications. */
interface ApplicationSettings {
  accepting: boolean;
  status: CohortStatus;
  form: { isActive: boolean } | null;
  startAt: Date | null;
  endAt: Date | null;
  /** How many tracks the cohort will have. */
  tracks: number;
}

/** What decides whether an active cohort may be ended. */
type RunningCohort = { name: string; endDate: Date };

const notFound = () => DomainError.notFound('Cohort not found');
const taughtBy = (userId: string): Prisma.CohortTrackWhereInput => ({
  track: { tutors: { some: { tutor: { userId } } } },
});

type Sort = NonNullable<ListCohortsQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.CohortOrderByWithRelationInput> = {
  name: (name) => ({ name }),
  startDate: (startDate) => ({ startDate }),
  endDate: (endDate) => ({ endDate }),
  status: (status) => ({ status }),
  students: (_count) => ({ students: { _count } }),
  tracks: (_count) => ({ tracks: { _count } }),
};

@Injectable()
export class CohortsService extends PrismaRepository {
  private readonly logger = new Logger(CohortsService.name);

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly students: StudentSummaryService,
    private readonly provisioning: AssessmentProvisioningService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** Admins see every cohort; trainers and tutors the ones with a track they teach. */
  async list(query: ListCohortsQueryDto, user: AuthenticatedUser) {
    const trackFilters: Prisma.CohortTrackWhereInput[] = [
      ...(query.trackId ? [{ trackId: query.trackId }] : []),
      ...(isAdmin(user) ? [] : [taughtBy(user.id)]),
    ];
    const where: Prisma.CohortWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.accepting !== undefined ? { acceptingApplications: query.accepting } : {}),
      ...(trackFilters.length ? { tracks: { some: { AND: trackFilters } } } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { description: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.cohort.findMany({
        where,
        include,
        orderBy: sortedBy<Sort, Prisma.CohortOrderByWithRelationInput>(query, SORT, [
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.cohort.count({ where }),
    ]);
    return { cohorts: rows.map((row) => present(row, true)), pagination: pagination(query, total) };
  }

  /**
   * The cohort's staff get everything. Anyone else, signed in or not, gets what an applicant
   * needs to apply (dates, tracks, the form), and only once the cohort is no longer a draft
   * or is taking applications.
   */
  async get(id: string, user: AuthenticatedUser | null): Promise<CohortDto> {
    const cohort = await this.db.cohort.findUnique({ where: { id }, include });
    if (!cohort) throw notFound();
    if (await this.isStaffOf(id, user)) return present(cohort, true);
    if (cohort.status === CohortStatus.DRAFT && !cohort.acceptingApplications) throw notFound();
    return present(cohort, false);
  }

  async listStudents(id: string, query: ListCohortStudentsQueryDto, user: AuthenticatedUser) {
    const exists = await this.db.cohort.count({ where: { id } });
    if (!exists) throw notFound();
    if (!(await this.isStaffOf(id, user))) {
      throw DomainError.forbidden('You can only see the students of cohorts you teach.');
    }
    const search = query.search;
    return this.students.list(
      {
        cohortId: id,
        // A tutor sees the students of the tracks they teach, as on the students list.
        ...(isAdmin(user) ? {} : { track: { tutors: { some: { tutor: { userId: user.id } } } } }),
        ...(query.status?.length ? { status: { in: query.status } } : {}),
        ...(search
          ? {
              OR: [
                { studentNumber: { contains: search, mode: 'insensitive' } },
                { user: { email: { contains: search, mode: 'insensitive' } } },
                { user: { profile: { firstName: { contains: search, mode: 'insensitive' } } } },
                { user: { profile: { lastName: { contains: search, mode: 'insensitive' } } } },
              ],
            }
          : {}),
      },
      query,
    );
  }

  async create(input: CreateCohortDto, user: AuthenticatedUser): Promise<CohortDto> {
    if (input.startDate < startOfDay(this.clock.now()) && user.role !== Role.SUPER_ADMIN) {
      throw DomainError.forbidden(
        'Only a super admin can create a cohort that has already started.',
      );
    }
    const cohort = await this.insert(input, user);
    if (needsEntryTests(cohort)) await this.provisioning.enqueue(cohort.id);
    return cohort;
  }

  @Transactional()
  private async insert(input: CreateCohortDto, user: AuthenticatedUser): Promise<CohortDto> {
    await this.lockCohorts();
    assertRunDates(input.startDate, input.endDate);
    const status = input.status ?? CohortStatus.DRAFT;
    const form = input.applicationFormId ? await this.requireForm(input.applicationFormId) : null;
    this.assertApplicationSettings({
      accepting: input.acceptingApplications ?? false,
      status,
      form,
      startAt: input.applicationStartAt ?? null,
      endAt: input.applicationEndAt ?? null,
      tracks: input.tracks?.length ?? 0,
    });
    this.assertEntryTestWindow(
      {
        from: input.entryTestStartAt ?? null,
        until: input.entryTestEndAt ?? null,
        applicationsEnd: input.applicationEndAt ?? null,
      },
      input.acceptingApplications ?? false,
    );
    const trackIds = input.tracks ?? [];
    await this.assertTracksExist(trackIds);
    if (status === CohortStatus.ACTIVE) {
      await this.completeOtherActiveCohorts(null, input.completeActiveCohort === true, user);
    }
    await this.assertDatesFree(null, null, {
      status,
      startDate: input.startDate,
      endDate: input.endDate,
      acceptingApplications: input.acceptingApplications ?? false,
      applicationStartAt: input.applicationStartAt ?? null,
      applicationEndAt: input.applicationEndAt ?? null,
    });

    const cohort = await this.db.cohort.create({
      data: {
        name: input.name,
        description: input.description,
        startDate: input.startDate,
        endDate: input.endDate,
        maxStudents: input.maxStudents,
        entryKnowledgeQuestions: input.entryKnowledgeQuestions,
        entryAptitudeQuestions: input.entryAptitudeQuestions,
        status,
        acceptingApplications: input.acceptingApplications ?? false,
        applicationStartAt: input.applicationStartAt ?? null,
        applicationEndAt: input.applicationEndAt ?? null,
        entryTestStartAt: input.entryTestStartAt ?? null,
        entryTestEndAt: input.entryTestEndAt ?? null,
        applicationFormId: input.applicationFormId ?? null,
        tracks: { create: trackIds.map((trackId) => ({ trackId })) },
      },
      include,
    });
    return present(cohort, true);
  }

  async update(id: string, input: UpdateCohortDto, user: AuthenticatedUser): Promise<CohortDto> {
    const { cohort, provision } = await this.change(id, input, user);
    if (provision) await this.provisioning.enqueue(id);
    return cohort;
  }

  @Transactional()
  private async change(
    id: string,
    input: UpdateCohortDto,
    user: AuthenticatedUser,
  ): Promise<{ cohort: CohortDto; provision: boolean }> {
    await this.lockCohorts();
    const existing = await this.db.cohort.findUnique({
      where: { id },
      include: {
        applicationForm: { select: { isActive: true } },
        tracks: { select: { trackId: true } },
        _count: { select: { students: true, applications: true } },
      },
    });
    if (!existing) throw notFound();
    this.assertEditable(existing, input);

    const status = input.status ?? existing.status;
    // Bringing its end date forward, or moving it to any other status, ends it early just the same.
    const ending =
      status !== CohortStatus.ACTIVE ||
      (input.endDate !== undefined && startOfDay(input.endDate) < startOfDay(existing.endDate));
    if (existing.status === CohortStatus.ACTIVE && ending) this.assertMayEnd([existing], user);

    assertRunDates(input.startDate ?? existing.startDate, input.endDate ?? existing.endDate);
    if (input.maxStudents !== undefined && input.maxStudents < existing._count.students) {
      throw DomainError.validation(
        'maxStudents',
        `This cohort already has ${existing._count.students} students.`,
      );
    }

    const completing = status === CohortStatus.COMPLETED && existing.status !== status;
    const form =
      input.applicationFormId === undefined
        ? existing.applicationForm
        : input.applicationFormId === null
          ? null
          : await this.requireForm(input.applicationFormId);
    // Completing a cohort stops applications, unless the same request says otherwise (refused).
    const accepting =
      input.acceptingApplications ?? (completing ? false : existing.acceptingApplications);
    this.assertApplicationSettings({
      accepting,
      status,
      form,
      startAt: pick(input.applicationStartAt, existing.applicationStartAt),
      endAt: pick(input.applicationEndAt, existing.applicationEndAt),
      tracks: (input.tracks ?? existing.tracks).length,
    });
    const testWindow = {
      from: pick(input.entryTestStartAt, existing.entryTestStartAt),
      until: pick(input.entryTestEndAt, existing.entryTestEndAt),
    };
    const windowMoved =
      !sameTime(testWindow.from, existing.entryTestStartAt) ||
      !sameTime(testWindow.until, existing.entryTestEndAt);
    const opening = accepting && !existing.acceptingApplications;
    // A cohort from before these dates existed can still have its other details changed.
    if (windowMoved || opening || input.applicationEndAt !== undefined) {
      this.assertEntryTestWindow(
        {
          ...testWindow,
          applicationsEnd: pick(input.applicationEndAt, existing.applicationEndAt),
        },
        accepting && (windowMoved || opening),
      );
    }

    const activating = status === CohortStatus.ACTIVE && existing.status !== CohortStatus.ACTIVE;
    if (activating) {
      await this.completeOtherActiveCohorts(id, input.completeActiveCohort === true, user);
    }
    const changed = {
      status,
      startDate: input.startDate ?? existing.startDate,
      endDate: input.endDate ?? existing.endDate,
      acceptingApplications: accepting,
      applicationStartAt: pick(input.applicationStartAt, existing.applicationStartAt),
      applicationEndAt: pick(input.applicationEndAt, existing.applicationEndAt),
    };
    await this.assertDatesFree(id, existing, changed);
    if (input.tracks) {
      await this.replaceTracks(
        id,
        existing.tracks.map((t) => t.trackId),
        input.tracks,
      );
    }

    const cohort = await this.db.cohort.update({
      where: { id },
      data: {
        name: input.name,
        description: input.description,
        startDate: input.startDate,
        endDate: input.endDate,
        maxStudents: input.maxStudents,
        entryKnowledgeQuestions: input.entryKnowledgeQuestions,
        entryAptitudeQuestions: input.entryAptitudeQuestions,
        status: input.status,
        acceptingApplications: accepting,
        applicationStartAt: input.applicationStartAt,
        applicationEndAt: input.applicationEndAt,
        entryTestStartAt: input.entryTestStartAt,
        entryTestEndAt: input.entryTestEndAt,
        applicationFormId: input.applicationFormId,
      },
      include,
    });
    if (windowMoved && testWindow.from && testWindow.until) {
      await this.provisioning.moveWindow(id, { from: testWindow.from, until: testWindow.until });
    }
    return {
      cohort: present(cohort, true),
      // When it first needs entry tests, and when its tracks change after that: a new track
      // needs its own. New dates may reopen a test that had closed before it was ever written.
      provision:
        needsEntryTests(changed) &&
        (!needsEntryTests(existing) || input.tracks !== undefined || windowMoved),
    };
  }

  /** Stops applications for every cohort whose closing day is over. */
  async closeExpiredApplications(): Promise<number> {
    const closed = await this.db.cohort.updateMany({
      where: {
        acceptingApplications: true,
        applicationEndAt: { lt: startOfDay(this.clock.now()) },
      },
      data: { acceptingApplications: false },
    });
    if (closed.count) this.logger.log({ count: closed.count }, 'Closed applications past deadline');
    return closed.count;
  }

  private async isStaffOf(cohortId: string, user: AuthenticatedUser | null): Promise<boolean> {
    if (!user) return false;
    if (isAdmin(user)) return true;
    if (user.role !== Role.TRAINER && user.role !== Role.TUTOR) return false;
    const teaches = await this.db.cohortTrack.count({
      where: { cohortId, ...taughtBy(user.id) },
    });
    return teaches > 0;
  }

  private assertApplicationSettings(settings: ApplicationSettings): void {
    const { startAt, endAt } = settings;
    if (startAt && endAt && endAt <= startAt) {
      throw DomainError.validation('applicationEndAt', 'Applications must close after they open.');
    }
    if (!settings.accepting) return;
    if (settings.status === CohortStatus.COMPLETED) {
      throw DomainError.validation(
        'acceptingApplications',
        'A completed cohort cannot take applications.',
      );
    }
    if (!settings.form) {
      throw DomainError.validation(
        'applicationFormId',
        'Choose an application form before opening applications.',
      );
    }
    if (!settings.form.isActive) {
      throw DomainError.validation(
        'applicationFormId',
        'The application form must be active before applications open.',
      );
    }
    if (!settings.tracks) {
      // Every form asks for a track, from the cohort's own: with none, nobody could submit it.
      throw DomainError.validation('tracks', 'Add a track before opening applications.');
    }
    if (endAt && applicationsCloseAt(endAt) <= this.clock.now()) {
      throw DomainError.validation(
        'applicationEndAt',
        'The closing date for applications has already passed.',
      );
    }
  }

  /** Refuses changes that would rewrite what students or applicants have already been through. */
  private assertEditable(
    existing: {
      status: CohortStatus;
      startDate: Date;
      applicationFormId: string | null;
      acceptingApplications: boolean;
      entryTestStartAt: Date | null;
      entryTestEndAt: Date | null;
      _count: { students: number; applications: number };
    },
    input: UpdateCohortDto,
  ): void {
    const now = this.clock.now();
    const refuse = (field: string, message: string) =>
      DomainError.conflict(ErrorCode.CONFLICT, message, field);

    if (
      existing.status === CohortStatus.COMPLETED &&
      (input.status ?? existing.status) === CohortStatus.COMPLETED
    ) {
      throw refuse('status', 'A completed cohort is a record and can’t be changed.');
    }
    const begun = existing.status === CohortStatus.ACTIVE && existing.startDate <= now;
    if (begun && input.startDate && !sameTime(input.startDate, existing.startDate)) {
      throw refuse('startDate', 'This cohort has already started, so its start date is fixed.');
    }
    if (!existing._count.applications) return;
    if (
      existing.applicationFormId &&
      input.applicationFormId !== undefined &&
      input.applicationFormId !== existing.applicationFormId
    ) {
      throw refuse(
        'applicationFormId',
        'People have already applied with this form, so it can’t be replaced.',
      );
    }
    const { entryTestStartAt: opens, entryTestEndAt: closes } = existing;
    if (!needsEntryTests(existing) || !opens || !closes || opens > now) return;
    if (input.entryTestStartAt !== undefined && !sameTime(input.entryTestStartAt, opens)) {
      throw refuse('entryTestStartAt', 'The entry test has already opened.');
    }
    if (
      input.entryTestEndAt !== undefined &&
      (!input.entryTestEndAt || input.entryTestEndAt < closes)
    ) {
      throw refuse(
        'entryTestEndAt',
        'The entry test has opened, so it can only close later than applicants were told.',
      );
    }
  }

  /** Both dates or neither; `required` once applicants can arrive and need a test to sit. */
  private assertEntryTestWindow(
    window: { from: Date | null; until: Date | null; applicationsEnd: Date | null },
    required: boolean,
  ): void {
    const { from, until, applicationsEnd } = window;
    if (!from && (until || required)) {
      throw DomainError.validation('entryTestStartAt', 'Choose when the entry test opens.');
    }
    if (!until && (from || required)) {
      throw DomainError.validation('entryTestEndAt', 'Choose when the entry test closes.');
    }
    if (!from || !until) return;
    if (until <= from) {
      throw DomainError.validation('entryTestEndAt', 'The entry test must close after it opens.');
    }
    if (applicationsEnd && until <= applicationsCloseAt(applicationsEnd)) {
      throw DomainError.validation(
        'entryTestEndAt',
        'The entry test must close after applications do, so the last applicants can sit it.',
      );
    }
    if (required && until <= this.clock.now()) {
      throw DomainError.validation('entryTestEndAt', 'That closing time has already passed.');
    }
  }

  private async requireForm(id: string): Promise<{ isActive: boolean }> {
    const form = await this.db.applicationForm.findUnique({
      where: { id },
      select: { isActive: true },
    });
    if (!form) {
      throw DomainError.validation('applicationFormId', 'That application form does not exist.');
    }
    return form;
  }

  private async assertTracksExist(trackIds: string[]): Promise<void> {
    if (!trackIds.length) return;
    const found = await this.db.track.count({ where: { id: { in: trackIds } } });
    if (found !== trackIds.length) {
      throw DomainError.validation('tracks', 'One of the tracks chosen no longer exists.');
    }
  }

  /** Adds and removes only what changed; a track with people on it cannot be removed. */
  private async replaceTracks(cohortId: string, current: string[], wanted: string[]) {
    const added = wanted.filter((trackId) => !current.includes(trackId));
    const removed = current.filter((trackId) => !wanted.includes(trackId));
    await this.assertTracksExist(added);
    if (removed.length) {
      const students = await this.db.student.count({
        where: { cohortId, trackId: { in: removed } },
      });
      const applications = await this.db.application.count({
        where: { cohortId, trackId: { in: removed } },
      });
      if (students + applications > 0) {
        throw DomainError.conflict(
          ErrorCode.CONFLICT,
          'A track you are removing still has students or applications in this cohort. Move them first.',
          'tracks',
        );
      }
      await this.db.cohortTrack.deleteMany({ where: { cohortId, trackId: { in: removed } } });
    }
    if (added.length) {
      await this.db.cohortTrack.createMany({
        data: added.map((trackId) => ({ cohortId, trackId })),
      });
    }
  }

  /**
   * Only one cohort is active at a time. Activating one while another is running is refused
   * unless the caller confirms it; confirmed, the running cohort is completed and its
   * applications stop, provided the caller may end it (see `assertMayEnd`).
   */
  private async completeOtherActiveCohorts(
    exceptId: string | null,
    confirmed: boolean,
    user: AuthenticatedUser,
  ): Promise<void> {
    const where: Prisma.CohortWhereInput = {
      status: CohortStatus.ACTIVE,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    };
    const active = await this.db.cohort.findMany({
      where,
      select: { name: true, endDate: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!active.length) return;
    if (!confirmed) {
      const names = active.map((cohort) => `"${cohort.name}"`).join(', ');
      const one = active.length === 1;
      throw DomainError.conflict(
        ErrorCode.ACTIVE_COHORT_EXISTS,
        `${names} ${one ? 'is the active cohort' : 'are active cohorts'}. Only one cohort can be active: ` +
          `making this one active completes ${one ? 'it' : 'them'} and closes ${one ? 'its' : 'their'} ` +
          `applications. ${this.earlyEndRefusal(active, user) ?? 'Confirm to continue.'}`,
        'status',
      );
    }
    this.assertMayEnd(active, user);
    const completed = await this.db.cohort.updateMany({
      where,
      data: { status: CohortStatus.COMPLETED, acceptingApplications: false },
    });
    this.logger.log({ count: completed.count }, 'Completed the previously active cohorts');
  }

  /**
   * Deletes a cohort that is not running and that nobody has applied to or joined. Any other is
   * part of people's records and is kept.
   */
  @Transactional()
  async remove(id: string): Promise<void> {
    await this.lockCohorts();
    await this.db.$queryRaw`SELECT 1 FROM "cohorts" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const cohort = await this.db.cohort.findUnique({ where: { id }, include });
    if (!cohort) throw notFound();
    if (cohort.status === CohortStatus.ACTIVE) {
      throw stillActive('An active cohort can’t be deleted.');
    }
    if (cohort.acceptingApplications) {
      throw stillActive('This cohort is taking applications. Close them before deleting it.');
    }
    const [certificates, meetings, openTests, attempts] = await Promise.all([
      this.db.certificate.count({ where: { cohortId: id } }),
      this.db.meeting.count({ where: { cohortId: id } }),
      this.db.assessmentDistribution.count({
        where: { cohortId: id, status: AssessmentDistributionStatus.ACTIVE },
      }),
      this.db.assessmentSession.count({ where: { distribution: { cohortId: id } } }),
    ]);
    assertUnused(`“${cohort.name}”`, [
      [cohort._count.students, 'student', 'students'],
      [cohort._count.applications, 'application', 'applications'],
      [certificates, 'certificate', 'certificates'],
      [meetings, 'session', 'sessions'],
      [openTests, 'open assessment', 'open assessments'],
      [attempts, 'assessment attempt', 'assessment attempts'],
    ]);
    // Links sent to people who never applied. With the cohort gone they lead nowhere.
    await this.db.applicationNonceToken.deleteMany({ where: { cohortId: id } });
    await this.db.cohort.delete({ where: { id } });
  }

  /** Changes to cohorts take turns, so what each one checks about the others still holds. */
  private async lockCohorts(): Promise<void> {
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cohorts:activate'))`;
  }

  /**
   * No two cohorts run on the same day, and no two take applications on the same day. One may
   * take applications while another runs. Dates this change leaves alone are not checked again.
   */
  private async assertDatesFree(
    id: string | null,
    before: CohortDates | null,
    after: CohortDates,
  ): Promise<void> {
    const now = this.clock.now();
    const run = runSpan(after, now);
    const window = applicationSpan(after, now);
    const checkRun = run !== null && !sameSpan(run, before && runSpan(before, now));
    const checkWindow =
      window !== null && !sameSpan(window, before && applicationSpan(before, now));
    if (!checkRun && !checkWindow) return;

    const others = await this.db.cohort.findMany({
      where: { status: { not: CohortStatus.DRAFT }, ...(id ? { id: { not: id } } : {}) },
      select: {
        name: true,
        status: true,
        startDate: true,
        endDate: true,
        acceptingApplications: true,
        applicationStartAt: true,
        applicationEndAt: true,
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    for (const other of others) {
      const taken = runSpan(other, now);
      if (checkRun && taken && overlaps(run, taken)) {
        throw DomainError.validation(
          run.from >= taken.from ? 'startDate' : 'endDate',
          `These dates overlap with "${other.name}", which runs from ${longDate(new Date(taken.from))} to ${longDate(new Date(taken.to))}.`,
        );
      }
      const takenWindow = applicationSpan(other, now);
      if (checkWindow && takenWindow && overlaps(window, takenWindow)) {
        const until = Number.isFinite(takenWindow.to)
          ? `until ${longDate(new Date(takenWindow.to))}`
          : 'with no closing date';
        throw DomainError.validation(
          window.from >= takenWindow.from ? 'applicationStartAt' : 'applicationEndAt',
          `"${other.name}" takes applications ${until}. Two cohorts cannot take applications at the same time.`,
        );
      }
    }
  }

  /** An active cohort runs until its end date; only a super admin may end it before then. */
  private assertMayEnd(active: RunningCohort[], user: AuthenticatedUser): void {
    const refusal = this.earlyEndRefusal(active, user);
    if (refusal) throw DomainError.forbidden(refusal);
  }

  /** Why this person may not end these active cohorts now, or null when they may. */
  private earlyEndRefusal(active: RunningCohort[], user: AuthenticatedUser): string | null {
    if (user.role === Role.SUPER_ADMIN) return null;
    const unfinished = active.filter((cohort) => !this.hasReachedEnd(cohort.endDate));
    if (!unfinished.length) return null;
    const runs = unfinished
      .map((cohort) => `"${cohort.name}" runs until ${longDate(cohort.endDate)}`)
      .join(' and ');
    return `${runs}. Only a super admin can end a cohort before its end date.`;
  }

  /** True from the start of the end date itself. */
  private hasReachedEnd(endDate: Date): boolean {
    return startOfDay(endDate) <= this.clock.now();
  }
}

const isAdmin = (user: AuthenticatedUser): boolean => ADMIN_ROLES.includes(user.role);

/** `undefined` keeps what is stored; `null` clears it. */
const pick = (given: Date | null | undefined, stored: Date | null): Date | null =>
  given === undefined ? stored : given;

/** A running cohort has entry tests, and so has the next one once it takes applications. */
const sameTime = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime();

const needsEntryTests = (cohort: { status: CohortStatus; acceptingApplications: boolean }) =>
  cohort.status === CohortStatus.ACTIVE ||
  (cohort.status === CohortStatus.UPCOMING && cohort.acceptingApplications);

const longDate = (date: Date): string =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(date);

function assertRunDates(start: Date, end: Date): void {
  if (end <= start) {
    throw DomainError.validation('endDate', 'The cohort must end after it starts.');
  }
}

function present(cohort: CohortRow, staff: boolean): CohortDto {
  const tracks = cohort.tracks.map(({ track }) => track);
  const tutorOf = (entry: (typeof tracks)[number]['tutors'][number]) => ({
    id: entry.tutor.id,
    role: entry.role,
    tutor: {
      id: entry.tutor.id,
      user: {
        id: entry.tutor.user.id,
        email: entry.tutor.user.email,
        firstName: entry.tutor.user.profile?.firstName ?? null,
        lastName: entry.tutor.user.profile?.lastName ?? null,
      },
    },
  });
  const tutors: CohortTutorDto[] = tracks.flatMap((track) =>
    track.tutors.map((entry) => ({ ...tutorOf(entry), trackId: track.id, trackName: track.name })),
  );
  return {
    id: cohort.id,
    name: cohort.name,
    description: cohort.description,
    tracks: tracks.map((track) => ({
      id: track.id,
      name: track.name,
      description: track.description,
      status: track.status,
      ...(staff ? { tutors: track.tutors.map(tutorOf) } : {}),
    })),
    ...(staff ? { tutors, instructorName: cohort.instructorName } : {}),
    startDate: cohort.startDate.toISOString(),
    endDate: cohort.endDate.toISOString(),
    ...(staff
      ? {
          maxStudents: cohort.maxStudents,
          entryKnowledgeQuestions: cohort.entryKnowledgeQuestions,
          entryAptitudeQuestions: cohort.entryAptitudeQuestions,
        }
      : {}),
    status: cohort.status,
    acceptingApplications: cohort.acceptingApplications,
    applicationStartAt: cohort.applicationStartAt?.toISOString() ?? null,
    applicationEndAt: cohort.applicationEndAt?.toISOString() ?? null,
    entryTestStartAt: cohort.entryTestStartAt?.toISOString() ?? null,
    entryTestEndAt: cohort.entryTestEndAt?.toISOString() ?? null,
    ...(staff
      ? { students: cohort._count.students, applicantCount: cohort._count.applications }
      : {}),
    applicationForm: cohort.applicationForm,
    createdAt: cohort.createdAt.toISOString(),
    updatedAt: cohort.updatedAt.toISOString(),
  };
}
