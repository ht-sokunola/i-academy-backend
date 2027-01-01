import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { pagination } from '../../common/dto/pagination.dto';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { assertUnused, stillActive } from '../../common/errors/in-use';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  AssessmentStatus,
  CohortStatus,
  ProgressStatus,
  StudentStatus,
  TrackStatus,
} from '../../generated/prisma/enums';
import { APPLICATION_VARIANT } from '../assessments/variant';
import { brokenLock, lockedItems, type TrackLocks } from './track-locks';
import type {
  AddTutorsDto,
  ReplaceTutorsDto,
  CreateTrackDto,
  ListTracksQueryDto,
  SyllabusItemDto,
  TrackDto,
  UpdateTrackDto,
} from './tracks.dto';

const include = {
  cohorts: { select: { cohort: { select: { id: true, name: true, status: true } } } },
  tutors: {
    select: {
      role: true,
      tutor: {
        select: {
          id: true,
          user: { select: { profile: { select: { firstName: true, lastName: true } } } },
        },
      },
    },
  },
  _count: { select: { cohorts: true } },
} satisfies Prisma.TrackInclude;

type TrackRow = Prisma.TrackGetPayload<{ include: typeof include }>;

const notFound = () => DomainError.notFound('Track not found');

type Sort = NonNullable<ListTracksQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.TrackOrderByWithRelationInput> = {
  name: (name) => ({ name }),
  createdAt: (createdAt) => ({ createdAt }),
  status: (status) => ({ status }),
  tutors: (_count) => ({ tutors: { _count } }),
  cohorts: (_count) => ({ cohorts: { _count } }),
};

@Injectable()
export class TracksService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** Anyone may browse the tracks on offer; drafts, retired tracks and tutors need a sign-in. */
  async list(query: ListTracksQueryDto, signedIn: boolean) {
    const where: Prisma.TrackWhereInput = {
      ...(signedIn
        ? query.status
          ? { status: query.status }
          : {}
        : { status: TrackStatus.ACTIVE }),
      ...(query.cohortId ? { cohorts: { some: { cohortId: query.cohortId } } } : {}),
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
      this.db.track.findMany({
        where,
        include,
        orderBy: sortedBy<Sort, Prisma.TrackOrderByWithRelationInput>(query, SORT, [
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.track.count({ where }),
    ]);
    return { tracks: rows.map((r) => present(r, signedIn)), pagination: pagination(query, total) };
  }

  async get(id: string, signedIn: boolean): Promise<TrackDto> {
    const track = await this.db.track.findUnique({ where: { id }, include });
    if (!track || (!signedIn && track.status !== TrackStatus.ACTIVE)) throw notFound();
    const shown = present(track, signedIn);
    return signedIn ? { ...shown, locks: await this.locksOn(track) } : shown;
  }

  async create(input: CreateTrackDto): Promise<TrackDto> {
    assertUniqueTitles(input.syllabus);
    await this.assertNameFree(input.name);
    const track = await this.db.track.create({
      data: {
        name: input.name,
        description: input.description,
        syllabus: toJson(input.syllabus),
        status: input.status ?? TrackStatus.DRAFT,
      },
      include,
    });
    return present(track, true);
  }

  @Transactional()
  async update(id: string, input: UpdateTrackDto): Promise<TrackDto> {
    await this.assertEditable(id, input);
    if (input.syllabus) assertUniqueTitles(input.syllabus);
    if (input.name !== undefined) await this.assertNameFree(input.name, id);
    const track = await this.db.track.update({
      where: { id },
      data: {
        name: input.name,
        description: input.description,
        status: input.status,
        ...(input.syllabus ? { syllabus: toJson(input.syllabus) } : {}),
      },
      include,
    });
    return present(track, true);
  }

  /** What the cohorts on this track already depend on. */
  private async locksOn(track: {
    id: string;
    status: TrackStatus;
    syllabus: Prisma.JsonValue;
  }): Promise<TrackLocks> {
    const syllabus = track.syllabus as unknown as SyllabusItemDto[];
    const cohorts = await this.db.cohort.findMany({
      where: {
        status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] },
        tracks: { some: { trackId: track.id } },
      },
      select: {
        id: true,
        status: true,
        startDate: true,
        endDate: true,
        taughtItems: { where: { trackId: track.id }, select: { title: true } },
      },
    });
    const running = cohorts
      .filter((cohort) => cohort.status === CohortStatus.ACTIVE)
      .map((cohort) => ({ ...cohort, taught: cohort.taughtItems.map((item) => item.title) }));
    const cohortId = { in: running.map((cohort) => cohort.id) };
    const [tests, milestones] = running.length
      ? await Promise.all([
          this.db.assessment.findMany({
            where: {
              trackId: track.id,
              cohortId,
              // An entry test is not about what the cohort has been taught.
              variant: { not: APPLICATION_VARIANT },
              status: { not: AssessmentStatus.FAILED },
            },
            select: { focusAreas: true },
          }),
          this.db.progressSnapshot.findMany({
            where: {
              status: ProgressStatus.COMPLETED,
              enrollment: { student: { trackId: track.id, cohortId } },
            },
            distinct: ['milestone'],
            select: { milestone: true },
          }),
        ])
      : [[], []];
    const used = [
      ...tests.flatMap((test) => test.focusAreas),
      ...milestones.map((row) => row.milestone),
    ];
    return {
      name: running.length > 0,
      status: track.status === TrackStatus.ACTIVE && cohorts.length > 0,
      syllabus: lockedItems(syllabus, running, used, this.clock.now()),
    };
  }

  private async assertEditable(id: string, input: UpdateTrackDto): Promise<void> {
    const track = await this.db.track.findUnique({
      where: { id },
      select: { id: true, name: true, status: true, syllabus: true },
    });
    if (!track) throw notFound();
    const locks = await this.locksOn(track);
    const refuse = (field: string, message: string) =>
      DomainError.conflict(ErrorCode.CONFLICT, message, field);

    if (locks.name && input.name !== undefined && input.name !== track.name) {
      throw refuse('name', 'A track can’t be renamed while a cohort is running on it.');
    }
    if (locks.status && input.status !== undefined && input.status !== track.status) {
      throw refuse(
        'status',
        'This track must stay active while a running or upcoming cohort uses it.',
      );
    }
    const broken =
      input.syllabus &&
      brokenLock(track.syllabus as unknown as SyllabusItemDto[], locks.syllabus, input.syllabus);
    if (broken) {
      throw refuse(
        'syllabus',
        `“${broken.title}” can’t be changed, moved or removed: the running cohort has covered it or been tested on it.`,
      );
    }
  }

  /** Adds tutors to the track; a tutor already on it keeps their place and gets the new role. */
  async addTutors(id: string, input: AddTutorsDto): Promise<TrackDto> {
    await this.require(id);
    await this.assertTutorsExist(input);
    await this.db.$transaction(
      input.tutors.map((t) =>
        this.db.trackTutor.upsert({
          where: { trackId_tutorId: { trackId: id, tutorId: t.tutorId } },
          create: { trackId: id, tutorId: t.tutorId, role: t.role ?? null },
          update: t.role === undefined ? {} : { role: t.role },
        }),
      ),
    );
    return this.get(id, true);
  }

  /** Sets the whole list. Someone left out stops teaching the track; someone kept keeps their place. */
  async replaceTutors(id: string, input: ReplaceTutorsDto): Promise<TrackDto> {
    await this.require(id);
    await this.assertTutorsExist(input);
    await this.db.$transaction([
      this.db.trackTutor.deleteMany({
        where: { trackId: id, tutorId: { notIn: input.tutors.map((t) => t.tutorId) } },
      }),
      ...input.tutors.map((t) =>
        this.db.trackTutor.upsert({
          where: { trackId_tutorId: { trackId: id, tutorId: t.tutorId } },
          create: { trackId: id, tutorId: t.tutorId, role: t.role ?? null },
          update: { role: t.role ?? null },
        }),
      ),
    ]);
    return this.get(id, true);
  }

  private async assertTutorsExist(input: ReplaceTutorsDto): Promise<void> {
    const ids = [...new Set(input.tutors.map((t) => t.tutorId))];
    const found = await this.db.tutor.count({ where: { id: { in: ids } } });
    if (found !== ids.length) {
      throw DomainError.validation('tutors', 'One of the tutors chosen no longer exists.');
    }
  }

  /**
   * Deletes a track nothing was ever done with. One with cohorts, students or applications is
   * part of their record, so it can only be archived.
   */
  @Transactional()
  async remove(id: string): Promise<void> {
    // Held so that nothing can be attached to the track while it is checked and deleted.
    await this.db.$queryRaw`SELECT 1 FROM "tracks" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const track = await this.require(id);
    if (track.status === TrackStatus.ACTIVE) {
      throw stillActive('An active track can’t be deleted. Make it inactive first.');
    }
    const where = { trackId: id };
    const [cohorts, students, applications, certificates, resources, assessments, distributions] =
      await Promise.all([
        this.db.cohortTrack.count({ where }),
        this.db.student.count({ where }),
        this.db.application.count({ where }),
        this.db.certificate.count({ where }),
        this.db.resource.count({ where: { ...where, deletedAt: null } }),
        this.db.assessment.count({ where }),
        this.db.assessmentDistribution.count({ where }),
      ]);
    assertUnused(
      `“${track.name}”`,
      [
        [cohorts, 'cohort', 'cohorts'],
        [students, 'student', 'students'],
        [applications, 'application', 'applications'],
        [certificates, 'certificate', 'certificates'],
        [resources, 'resource', 'resources'],
        [assessments || distributions, 'assessment', 'assessments'],
      ],
      track.status === TrackStatus.ARCHIVED ? undefined : 'Archive it instead.',
    );
    // Removed resources are kept as hidden rows, which would still hold on to the track.
    await this.db.resource.deleteMany({ where });
    await this.db.track.delete({ where: { id } });
  }

  /** Retires a track but keeps it: students and applications go on pointing at it. */
  async archive(id: string): Promise<TrackDto> {
    const track = await this.require(id);
    if (track.status === TrackStatus.ARCHIVED) {
      throw DomainError.badRequest(ErrorCode.CONFLICT, 'Track is already archived');
    }
    const [cohorts, students] = await Promise.all([
      this.db.cohortTrack.count({
        where: {
          trackId: id,
          cohort: { status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] } },
        },
      }),
      this.db.student.count({ where: { trackId: id, status: StudentStatus.ENROLLED } }),
    ]);
    if (cohorts > 0) {
      throw DomainError.badRequest(
        ErrorCode.CONFLICT,
        `This track is in use by ${cohorts} active ${cohorts === 1 ? 'cohort' : 'cohorts'} and cannot be archived.`,
      );
    }
    if (students > 0) {
      throw DomainError.badRequest(
        ErrorCode.CONFLICT,
        `This track has ${students} enrolled ${students === 1 ? 'student' : 'students'}. Reassign or withdraw them first.`,
      );
    }
    const archived = await this.db.track.update({
      where: { id },
      data: { status: TrackStatus.ARCHIVED },
      include,
    });
    return present(archived, true);
  }

  private async require(id: string) {
    const track = await this.db.track.findUnique({
      where: { id },
      select: { name: true, status: true },
    });
    if (!track) throw notFound();
    return track;
  }

  private async assertNameFree(name: string, exceptId?: string): Promise<void> {
    const taken = await this.db.track.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'A track with this name already exists',
        'name',
      );
    }
  }
}

function assertUniqueTitles(items: SyllabusItemDto[]): void {
  const titles = items.map((i) => i.title.trim().toLowerCase());
  if (new Set(titles).size !== titles.length) {
    throw DomainError.validation('syllabus', 'Syllabus items must have unique titles');
  }
}

const toJson = (items: SyllabusItemDto[]): Prisma.InputJsonValue =>
  items.map((i) => ({ title: i.title, description: i.description }));

function present(track: TrackRow, signedIn: boolean): TrackDto {
  return {
    id: track.id,
    name: track.name,
    description: track.description,
    syllabus: track.syllabus as unknown as SyllabusItemDto[],
    status: track.status,
    cohortCount: track._count.cohorts,
    cohorts: track.cohorts.map(({ cohort }) => cohort),
    ...(signedIn
      ? {
          tutors: track.tutors.map(({ role, tutor }) => ({
            id: tutor.id,
            role,
            firstName: tutor.user.profile?.firstName ?? '',
            lastName: tutor.user.profile?.lastName ?? '',
          })),
        }
      : {}),
    createdAt: track.createdAt.toISOString(),
    updatedAt: track.updatedAt.toISOString(),
  };
}
