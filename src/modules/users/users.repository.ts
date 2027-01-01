import { Injectable } from '@nestjs/common';
import { emptyLast, sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import type { Use } from '../../common/errors/in-use';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import type { Prisma } from '../../generated/prisma/client';
import { Role, UserStatus } from '../../generated/prisma/enums';

const withProfile = { profile: true } satisfies Prisma.UserInclude;
export type UserWithProfile = Prisma.UserGetPayload<{ include: typeof withProfile }>;

export interface UserFilter {
  role?: Role;
  status?: UserStatus;
  search?: string;
}

export type UserSort = 'name' | 'role' | 'status' | 'createdAt' | 'lastLogin';
export interface UserSorting {
  sort?: UserSort;
  order: SortOrder;
}

const SORT: Record<UserSort, (order: SortOrder) => Prisma.UserOrderByWithRelationInput> = {
  name: (firstName) => ({ profile: { firstName } }),
  role: (role) => ({ role }),
  status: (status) => ({ status }),
  createdAt: (createdAt) => ({ createdAt }),
  lastLogin: (order) => ({ lastLogin: emptyLast(order) }),
};

function where(filter: UserFilter): Prisma.UserWhereInput {
  const search = filter.search?.trim();
  return {
    ...(filter.role ? { role: filter.role } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' } },
            { profile: { firstName: { contains: search, mode: 'insensitive' } } },
            { profile: { lastName: { contains: search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
}

@Injectable()
export class UsersRepository extends PrismaRepository {
  findById(id: string): Promise<UserWithProfile | null> {
    return this.db.user.findUnique({ where: { id }, include: withProfile });
  }

  async list(
    filter: UserFilter,
    skip: number,
    take: number,
    sorting: UserSorting = { order: 'asc' },
  ): Promise<{ users: UserWithProfile[]; total: number }> {
    const [users, total] = await Promise.all([
      this.db.user.findMany({
        where: where(filter),
        include: withProfile,
        // `id` breaks ties so pages never repeat or skip a row.
        orderBy: sortedBy<UserSort, Prisma.UserOrderByWithRelationInput>(sorting, SORT, [
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip,
        take,
      }),
      this.db.user.count({ where: where(filter) }),
    ]);
    return { users, total };
  }

  /** Users per status for the same role and search, whatever status is being viewed. */
  async countByStatus(filter: UserFilter): Promise<Partial<Record<UserStatus, number>>> {
    const rows = await this.db.user.groupBy({
      by: ['status'],
      where: where({ ...filter, status: undefined }),
      _count: { _all: true },
    });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }

  countByRole(role: Role): Promise<number> {
    return this.db.user.count({ where: { role } });
  }

  listByRole(role: Role): Promise<UserWithProfile[]> {
    return this.db.user.findMany({
      where: { role },
      include: withProfile,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Held until the transaction ends, so two runs cannot both find no super admin. */
  async lockSuperAdmins(): Promise<void> {
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('first-super-admin'))`;
  }

  /**
   * A tutor or trainer account needs a tutor profile to appear on the tutors list and be put
   * on a track. Safe to call twice: an existing profile is left as it is.
   */
  async ensureTutorProfile(userId: string): Promise<void> {
    await this.db.tutor.upsert({
      where: { userId },
      update: {},
      create: { userId, specialties: [] },
    });
  }

  async emailTaken(email: string, exceptUserId?: string): Promise<boolean> {
    const found = await this.db.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
      },
      select: { id: true },
    });
    return found !== null;
  }

  create(
    data: Pick<Prisma.UserUncheckedCreateInput, 'email' | 'passwordHash' | 'role' | 'status'>,
    profile?: { firstName: string; lastName: string; phone: string | null },
  ): Promise<UserWithProfile> {
    return this.db.user.create({
      data: { ...data, ...(profile ? { profile: { create: profile } } : {}) },
      include: withProfile,
    });
  }

  update(
    id: string,
    data: Prisma.UserUncheckedUpdateInput,
    profile?: { firstName: string; lastName: string; phone: string | null },
  ): Promise<UserWithProfile> {
    return this.db.user.update({
      where: { id },
      data: {
        ...data,
        ...(profile ? { profile: { upsert: { create: profile, update: profile } } } : {}),
      },
      include: withProfile,
    });
  }

  async setAvatarKey(user: UserWithProfile, avatarKey: string | null): Promise<void> {
    await this.db.profile.upsert({
      where: { userId: user.id },
      update: { avatarKey },
      create: { userId: user.id, firstName: '', lastName: '', avatarKey },
    });
  }

  /** Held until the transaction ends, so nothing can be recorded against the account meanwhile. */
  async lock(id: string): Promise<void> {
    await this.db.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${id}::uuid FOR UPDATE`;
  }

  /** What the person has done or has on file, which must stay attributable to them. */
  async footprint({ id, email }: { id: string; email: string }): Promise<Use[]> {
    const createdById = id;
    const [students, applications, reviews, notes, certificates, resources] = await Promise.all([
      this.db.student.count({ where: { userId: id } }),
      this.db.application.count({
        where: { applicantEmail: { equals: email, mode: 'insensitive' } },
      }),
      this.db.application.count({ where: { reviewerId: id } }),
      this.db.applicationNote.count({ where: { authorId: id } }),
      this.db.certificate.count({ where: { OR: [{ issuedById: id }, { revokedById: id }] } }),
      this.db.resource.count({ where: { createdById } }),
    ]);
    const [meetings, assessments, notifications, templates, emails] = await Promise.all([
      this.db.meeting.count({ where: { organizerId: id } }),
      this.db.assessment.count({ where: { createdById } }),
      this.db.notification.count({ where: { createdById } }),
      this.db.emailTemplate.count({ where: { createdById } }),
      this.db.emailMessage.count({ where: { sentById: id } }),
    ]);
    return [
      [students, 'student record', 'student records'],
      [applications, 'application', 'applications'],
      [reviews, 'reviewed application', 'reviewed applications'],
      [notes, 'application note', 'application notes'],
      [certificates, 'certificate', 'certificates'],
      [resources, 'resource', 'resources'],
      [meetings, 'session', 'sessions'],
      [assessments, 'assessment', 'assessments'],
      [notifications, 'notification', 'notifications'],
      [templates, 'email template', 'email templates'],
      [emails, 'sent email', 'sent emails'],
    ];
  }

  /** What hangs on someone's role: a student record, and how many tracks they teach. */
  async roleUse(id: string): Promise<{ student: boolean; teaches: number }> {
    const [students, teaches] = await Promise.all([
      this.db.student.count({ where: { userId: id } }),
      this.db.trackTutor.count({ where: { tutor: { userId: id } } }),
    ]);
    return { student: students > 0, teaches };
  }

  /** Removes the account and its own details. Answers with the stored files left to delete. */
  async erase(id: string): Promise<string[]> {
    const [documents, profile] = await Promise.all([
      this.db.tutorDocument.findMany({
        where: { tutor: { userId: id } },
        select: { fileKey: true },
      }),
      this.db.profile.findUnique({ where: { userId: id }, select: { avatarKey: true } }),
    ]);
    await this.db.tutorDocument.deleteMany({ where: { tutor: { userId: id } } });
    await this.db.tutorAvailability.deleteMany({ where: { tutor: { userId: id } } });
    await this.db.tutor.deleteMany({ where: { userId: id } });
    await this.db.applicationNonceToken.deleteMany({ where: { userId: id } });
    await this.db.passwordResetToken.deleteMany({ where: { userId: id } });
    await this.db.profile.deleteMany({ where: { userId: id } });
    await this.db.user.delete({ where: { id } });
    return [...documents.map((d) => d.fileKey), ...(profile?.avatarKey ? [profile.avatarKey] : [])];
  }
}
