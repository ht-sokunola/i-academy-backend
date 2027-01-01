import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { CohortStatus } from '../../generated/prisma/enums';
import type { MarkTaughtDto, TrackProgressDto } from './cohorts.dto';

/** What a cohort has been taught, track by track, as its tutors mark it. */
@Injectable()
export class SyllabusProgressService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** The cohort's tracks the caller may see: all of them for an admin, their own for a tutor. */
  async list(cohortId: string, user: AuthenticatedUser): Promise<TrackProgressDto[]> {
    const { tracks } = await this.visible(cohortId, user);
    const taught = await this.db.cohortTaughtItem.findMany({
      where: { cohortId, trackId: { in: tracks.map((track) => track.id) } },
    });
    const taughtAt = new Map(taught.map((row) => [`${row.trackId}:${row.title}`, row.taughtAt]));
    return tracks.map((track) => ({
      id: track.id,
      name: track.name,
      items: (track.syllabus as { title: string; description: string }[]).map((item) => ({
        title: item.title,
        taughtAt: taughtAt.get(`${track.id}:${item.title}`)?.toISOString() ?? null,
      })),
    }));
  }

  @Transactional()
  async mark(
    cohortId: string,
    trackId: string,
    input: MarkTaughtDto,
    user: AuthenticatedUser,
  ): Promise<TrackProgressDto[]> {
    const { status, tracks } = await this.visible(cohortId, user);
    const track = tracks.find((one) => one.id === trackId);
    if (!track) throw DomainError.notFound('Track not found in this cohort');
    if (status !== CohortStatus.ACTIVE) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'Only a running cohort’s syllabus can be marked.',
      );
    }
    const titles = (track.syllabus as { title: string }[]).map((item) => item.title);
    if (!titles.includes(input.title)) {
      throw DomainError.validation('title', 'That item is not in the track’s syllabus.');
    }
    const key = { cohortId, trackId, title: input.title };
    if (input.taught) {
      await this.db.cohortTaughtItem.upsert({
        where: { cohortId_trackId_title: key },
        // Marking it again keeps the first date.
        update: {},
        create: { id: newId(), ...key, taughtAt: this.clock.now(), markedById: user.id },
      });
    } else {
      await this.db.cohortTaughtItem.deleteMany({ where: key });
    }
    return this.list(cohortId, user);
  }

  private async visible(cohortId: string, user: AuthenticatedUser) {
    const admin = (ADMIN_ROLES as readonly string[]).includes(user.role);
    const cohort = await this.db.cohort.findUnique({
      where: { id: cohortId },
      select: {
        status: true,
        tracks: {
          where: admin ? {} : { track: { tutors: { some: { tutor: { userId: user.id } } } } },
          orderBy: { assignedAt: 'asc' },
          select: { track: { select: { id: true, name: true, syllabus: true } } },
        },
      },
    });
    if (!cohort || (!admin && !cohort.tracks.length))
      throw DomainError.notFound('Cohort not found');
    return { status: cohort.status, tracks: cohort.tracks.map((row) => row.track) };
  }
}
