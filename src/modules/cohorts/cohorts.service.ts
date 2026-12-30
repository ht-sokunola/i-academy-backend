import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { pagination } from '../../common/dto/pagination.dto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { CohortStatus, Role } from '../../generated/prisma/enums';
import { AssessmentProvisioningService } from '../assessments/assessment-provisioning.service';
import { StudentSummaryService } from '../students/student-summary.service';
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
}

const notFound = () => DomainError.notFound('Cohort not found');
const taughtBy = (userId: string): Prisma.CohortTrackWhereInput => ({
  track: { tutors: { some: { tutor: { userId } } } },
});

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
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
    const cohort = await this.insert(input);
    if (cohort.status === CohortStatus.ACTIVE) await this.provisioning.enqueue(cohort.id);
    return cohort;
  }

  @Transactional()
  private async insert(input: CreateCohortDto): Promise<CohortDto> {
    assertRunDates(input.startDate, input.endDate);
    const status = input.status ?? CohortStatus.DRAFT;
    const form = input.applicationFormId ? await this.requireForm(input.applicationFormId) : null;
    this.assertApplicationSettings({
      accepting: input.acceptingApplications ?? false,
      status,
      form,
      startAt: input.applicationStartAt ?? null,
      endAt: input.applicationEndAt ?? null,
    });
    const trackIds = input.tracks ?? [];
    await this.assertTracksExist(trackIds);
    if (status === CohortStatus.ACTIVE) await this.completeOtherActiveCohorts(null);

    const cohort = await this.db.cohort.create({
      data: {
        name: input.name,
        description: input.description,
        startDate: input.startDate,
        endDate: input.endDate,
        maxStudents: input.maxStudents,
        status,
        acceptingApplications: input.acceptingApplications ?? false,
        applicationStartAt: input.applicationStartAt ?? null,
        applicationEndAt: input.applicationEndAt ?? null,
        applicationFormId: input.applicationFormId ?? null,
        tracks: { create: trackIds.map((trackId) => ({ trackId })) },
      },
      include,
    });
    return present(cohort, true);
  }

  async update(id: string, input: UpdateCohortDto): Promise<CohortDto> {
    const { cohort, provision } = await this.change(id, input);
    if (provision) await this.provisioning.enqueue(id);
    return cohort;
  }

  @Transactional()
  private async change(
    id: string,
    input: UpdateCohortDto,
  ): Promise<{ cohort: CohortDto; provision: boolean }> {
    const existing = await this.db.cohort.findUnique({
      where: { id },
      include: {
        applicationForm: { select: { isActive: true } },
        tracks: { select: { trackId: true } },
        _count: { select: { students: true } },
      },
    });
    if (!existing) throw notFound();

    assertRunDates(input.startDate ?? existing.startDate, input.endDate ?? existing.endDate);
    if (input.maxStudents !== undefined && input.maxStudents < existing._count.students) {
      throw DomainError.validation(
        'maxStudents',
        `This cohort already has ${existing._count.students} students.`,
      );
    }

    const status = input.status ?? existing.status;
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
    });

    const activating = status === CohortStatus.ACTIVE && existing.status !== CohortStatus.ACTIVE;
    if (activating) await this.completeOtherActiveCohorts(id);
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
        status: input.status,
        acceptingApplications: accepting,
        applicationStartAt: input.applicationStartAt,
        applicationEndAt: input.applicationEndAt,
        applicationFormId: input.applicationFormId,
      },
      include,
    });
    return {
      cohort: present(cohort, true),
      // On activation, and when the tracks of an already active cohort change: a new track
      // needs its own entry test.
      provision: status === CohortStatus.ACTIVE && (activating || input.tracks !== undefined),
    };
  }

  /** Stops applications for every cohort whose closing date has passed. */
  async closeExpiredApplications(): Promise<number> {
    const closed = await this.db.cohort.updateMany({
      where: { acceptingApplications: true, applicationEndAt: { lte: this.clock.now() } },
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
    if (endAt && endAt <= this.clock.now()) {
      throw DomainError.validation(
        'applicationEndAt',
        'The closing date for applications has already passed.',
      );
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
   * Only one cohort is active at a time: activating one completes the others and stops their
   * applications. The lock makes two activations at once take turns.
   */
  private async completeOtherActiveCohorts(exceptId: string | null): Promise<void> {
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cohorts:activate'))`;
    const completed = await this.db.cohort.updateMany({
      where: { status: CohortStatus.ACTIVE, ...(exceptId ? { id: { not: exceptId } } : {}) },
      data: { status: CohortStatus.COMPLETED, acceptingApplications: false },
    });
    if (completed.count) {
      this.logger.log({ count: completed.count }, 'Completed the previously active cohorts');
    }
  }
}

const isAdmin = (user: AuthenticatedUser): boolean => ADMIN_ROLES.includes(user.role);

/** `undefined` keeps what is stored; `null` clears it. */
const pick = (given: Date | null | undefined, stored: Date | null): Date | null =>
  given === undefined ? stored : given;

function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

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
    ...(staff ? { maxStudents: cohort.maxStudents } : {}),
    status: cohort.status,
    acceptingApplications: cohort.acceptingApplications,
    applicationStartAt: cohort.applicationStartAt?.toISOString() ?? null,
    applicationEndAt: cohort.applicationEndAt?.toISOString() ?? null,
    ...(staff
      ? { students: cohort._count.students, applicantCount: cohort._count.applications }
      : {}),
    applicationForm: cohort.applicationForm,
    createdAt: cohort.createdAt.toISOString(),
    updatedAt: cohort.updatedAt.toISOString(),
  };
}
