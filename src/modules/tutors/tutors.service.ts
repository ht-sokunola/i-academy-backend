import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { pagination } from '../../common/dto/pagination.dto';
import { emptyLast, sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { stillActive } from '../../common/errors/in-use';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { decodeUpload, DOCUMENT_TYPES } from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { Role, TutorStatus, UserStatus } from '../../generated/prisma/enums';
import { documentFileName } from '../applications/document-names';
import { UsersService } from '../users/users.service';
import type { TutorDto } from './tutors.responses';
import type {
  AvailabilitySlotDto,
  CreateTutorDto,
  ListTutorsQueryDto,
  UpdateTutorDto,
  UploadTutorDocumentDto,
} from './tutors.dto';

const tutorInclude = {
  user: { include: { profile: true } },
  availabilities: { orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] },
  documents: { orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }] },
  tracks: {
    include: { track: { select: { id: true, name: true, status: true } } },
    orderBy: { assignedAt: 'asc' },
  },
} satisfies Prisma.TutorInclude;

type TutorRow = Prisma.TutorGetPayload<{ include: typeof tutorInclude }>;

const MAX_DOCUMENTS = 30;
const tutorNotFound = () => DomainError.notFound('Tutor not found');

const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};
const toTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** A tutor who is invited or active has a working account; one set aside does not. */
const accountStatus = (status: TutorStatus): UserStatus =>
  status === TutorStatus.INACTIVE || status === TutorStatus.ARCHIVED
    ? UserStatus.INACTIVE
    : UserStatus.ACTIVE;

function cleanSpecialties(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function assertTimezone(timezone: string | undefined): void {
  if (!timezone) return;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
  } catch {
    throw DomainError.validation('timezone', 'Choose a time zone such as Africa/Lagos.');
  }
}

/** Slots as stored (minutes from midnight), refused if one ends before it starts or two overlap. */
function slotRows(tutorId: string, slots: AvailabilitySlotDto[]) {
  const rows = slots.map((slot) => ({
    tutorId,
    dayOfWeek: slot.dayOfWeek,
    startTime: toMinutes(slot.startTime),
    endTime: toMinutes(slot.endTime),
    note: slot.note || null,
  }));
  if (rows.some((row) => row.endTime <= row.startTime)) {
    throw DomainError.validation('availability', 'Each slot must end after it starts.');
  }
  const sorted = [...rows].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime - b.startTime);
  const overlaps = sorted.some(
    (row, index) =>
      index > 0 &&
      sorted[index - 1].dayOfWeek === row.dayOfWeek &&
      sorted[index - 1].endTime > row.startTime,
  );
  if (overlaps) {
    throw DomainError.validation('availability', 'Two slots on the same day overlap.');
  }
  return rows;
}

type Sort = NonNullable<ListTutorsQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.TutorOrderByWithRelationInput> = {
  name: (firstName) => ({ user: { profile: { firstName } } }),
  yearsExperience: (order) => ({ yearsExperience: emptyLast(order) }),
  status: (status) => ({ status }),
  createdAt: (createdAt) => ({ createdAt }),
};

@Injectable()
export class TutorsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly users: UsersService,
    private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  async list(query: ListTutorsQueryDto) {
    const search = query.search;
    const where: Prisma.TutorWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.timezone ? { timezone: { equals: query.timezone, mode: 'insensitive' } } : {}),
      ...(search
        ? {
            OR: [
              { user: { email: { contains: search, mode: 'insensitive' } } },
              { user: { profile: { firstName: { contains: search, mode: 'insensitive' } } } },
              { user: { profile: { lastName: { contains: search, mode: 'insensitive' } } } },
              { headline: { contains: search, mode: 'insensitive' } },
              { bio: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.tutor.findMany({
        where,
        include: tutorInclude,
        orderBy: sortedBy<Sort, Prisma.TutorOrderByWithRelationInput>(query, SORT, [
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.tutor.count({ where }),
    ]);
    return {
      tutors: await Promise.all(rows.map((row) => this.present(row))),
      pagination: pagination(query, total),
    };
  }

  /** For admins, and for the tutor themselves (by tutor id or their user id). */
  async get(idOrUserId: string, user: AuthenticatedUser) {
    return this.present(await this.open(idOrUserId, user));
  }

  /**
   * Makes the account (which emails the tutor a link to choose a password) and then the tutor
   * record. If the second step fails, sending the same request again finishes the job.
   */
  async create(input: CreateTutorDto) {
    assertTimezone(input.timezone);
    const status = input.status ?? TutorStatus.INVITED;
    const existing = await this.db.user.findFirst({
      where: { email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true, role: true, tutor: { select: { id: true } } },
    });
    if (existing?.tutor) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'A tutor with this email already exists.',
        'email',
      );
    }
    if (existing && existing.role !== Role.TUTOR && existing.role !== Role.TRAINER) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'This email belongs to an account that is not a tutor’s.',
        'email',
      );
    }
    const slots = slotRows('', input.availability ?? []);
    const userId =
      existing?.id ??
      (
        await this.users.create({
          email: input.email,
          role: Role.TUTOR,
          status: accountStatus(status),
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone,
        })
      ).id;
    const id = await this.insert(userId, status, input, slots);
    return this.present(await this.require(id));
  }

  @Transactional()
  private async insert(
    userId: string,
    status: TutorStatus,
    input: CreateTutorDto,
    slots: ReturnType<typeof slotRows>,
  ): Promise<string> {
    const details = {
      status,
      bio: input.bio ?? null,
      headline: input.headline ?? null,
      timezone: input.timezone ?? null,
      yearsExperience: input.yearsExperience ?? null,
      specialties: cleanSpecialties(input.specialties ?? []),
    };
    // Making the account already gave it an empty tutor profile; this fills it in.
    const tutor = await this.db.tutor.upsert({
      where: { userId },
      update: details,
      create: { userId, ...details },
    });
    if (slots.length) {
      await this.db.tutorAvailability.createMany({
        data: slots.map((slot) => ({ ...slot, tutorId: tutor.id })),
      });
    }
    return tutor.id;
  }

  async update(id: string, input: UpdateTutorDto, actor: AuthenticatedUser) {
    assertTimezone(input.timezone);
    const tutor = await this.require(id);
    // The account side goes through the users service, which checks the email is free, ends
    // stale sessions and keeps the rules on who may change whom.
    if (input.email || input.firstName || input.lastName || input.phone !== undefined) {
      await this.users.update(actor, tutor.userId, {
        email: input.email,
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
      });
    }
    if (input.status && input.status !== tutor.status) {
      await this.users.updateStatus(actor, tutor.userId, accountStatus(input.status));
    }
    await this.db.tutor.update({
      where: { id },
      data: {
        bio: input.bio,
        headline: input.headline,
        timezone: input.timezone,
        yearsExperience: input.yearsExperience,
        status: input.status,
        specialties: input.specialties ? cleanSpecialties(input.specialties) : undefined,
      },
    });
    return this.present(await this.require(id));
  }

  /** Deletes a tutor who is not active, with their account. Refused once they have history. */
  async remove(id: string, actor: AuthenticatedUser): Promise<void> {
    const tutor = await this.require(id);
    if (tutor.status === TutorStatus.ACTIVE) {
      throw stillActive('An active tutor can’t be deleted. Make them inactive first.');
    }
    await this.users.erase(actor, tutor.userId);
  }

  /** Replaces the tutor's week. An admin or the tutor may do it. */
  async updateAvailability(
    idOrUserId: string,
    slots: AvailabilitySlotDto[],
    user: AuthenticatedUser,
  ) {
    const tutor = await this.open(idOrUserId, user);
    await this.replaceSlots(tutor.id, slotRows(tutor.id, slots));
    return this.present(await this.require(tutor.id));
  }

  @Transactional()
  private async replaceSlots(tutorId: string, rows: ReturnType<typeof slotRows>): Promise<void> {
    await this.db.tutorAvailability.deleteMany({ where: { tutorId } });
    if (rows.length) await this.db.tutorAvailability.createMany({ data: rows });
  }

  async uploadDocument(id: string, input: UploadTutorDocumentDto) {
    const tutor = await this.require(id);
    if (tutor.documents.length >= MAX_DOCUMENTS) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        `A tutor can hold ${MAX_DOCUMENTS} documents at most. Remove one first.`,
      );
    }
    const file = decodeUpload(
      { contentType: input.contentType ?? '', base64Data: input.base64Data },
      DOCUMENT_TYPES,
      'Upload a PDF, an image or an Office file.',
    );
    const now = this.clock.now();
    const fileName = documentFileName(
      {
        firstName: tutor.user.profile?.firstName ?? '',
        lastName: tutor.user.profile?.lastName ?? '',
      },
      input.category?.toLowerCase(),
      input.fileName,
      now,
    );
    const key = `tutors/${id}/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    try {
      await this.db.tutorDocument.create({
        data: {
          tutorId: id,
          fileKey: key,
          fileName,
          fileType: file.contentType,
          category: input.category ?? null,
          expiresAt: input.expiresAt ?? null,
          metadata: input.metadata,
          uploadedAt: now,
        },
      });
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
    return this.present(await this.require(id));
  }

  async deleteDocument(id: string, documentId: string) {
    await this.require(id);
    const document = await this.db.tutorDocument.findFirst({
      where: { id: documentId, tutorId: id },
    });
    if (!document) throw DomainError.notFound('Document not found');
    await this.db.tutorDocument.delete({ where: { id: documentId } });
    await this.storage.delete(document.fileKey);
    return this.present(await this.require(id));
  }

  private async require(id: string): Promise<TutorRow> {
    const tutor = await this.db.tutor.findUnique({ where: { id }, include: tutorInclude });
    if (!tutor) throw tutorNotFound();
    return tutor;
  }

  /** The tutor, for an admin or for themselves. Anyone else is told there is no such tutor. */
  private async open(idOrUserId: string, user: AuthenticatedUser): Promise<TutorRow> {
    const tutor = await this.db.tutor.findFirst({
      where: { OR: [{ id: idOrUserId }, { userId: idOrUserId }] },
      include: tutorInclude,
    });
    if (!tutor) throw tutorNotFound();
    if (!ADMIN_ROLES.includes(user.role) && tutor.userId !== user.id) throw tutorNotFound();
    return tutor;
  }

  private async present(tutor: TutorRow): Promise<TutorDto> {
    const profile = tutor.user.profile;
    const specialties = Array.isArray(tutor.specialties)
      ? tutor.specialties.filter((item): item is string => typeof item === 'string')
      : [];
    return {
      id: tutor.id,
      status: tutor.status,
      bio: tutor.bio,
      headline: tutor.headline,
      timezone: tutor.timezone,
      yearsExperience: tutor.yearsExperience,
      specialties,
      createdAt: tutor.createdAt.toISOString(),
      updatedAt: tutor.updatedAt.toISOString(),
      user: {
        id: tutor.user.id,
        email: tutor.user.email,
        role: tutor.user.role,
        status: tutor.user.status,
        firstName: profile?.firstName ?? null,
        lastName: profile?.lastName ?? null,
        phone: profile?.phone ?? null,
        avatarUrl: profile?.avatarKey
          ? await this.storage.signedUrl(profile.avatarKey, DOCUMENT_URL_TTL_SECONDS)
          : null,
      },
      availability: tutor.availabilities.map((slot) => ({
        id: slot.id,
        dayOfWeek: slot.dayOfWeek,
        startTime: toTime(slot.startTime),
        endTime: toTime(slot.endTime),
        note: slot.note,
      })),
      documents: await Promise.all(
        tutor.documents.map(async (doc) => ({
          id: doc.id,
          fileKey: doc.fileKey,
          fileName: doc.fileName,
          fileType: doc.fileType,
          category: doc.category,
          expiresAt: doc.expiresAt?.toISOString() ?? null,
          uploadedAt: doc.uploadedAt.toISOString(),
          url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
        })),
      ),
      tracks: tutor.tracks.map((assignment) => assignment.track),
    };
  }
}
