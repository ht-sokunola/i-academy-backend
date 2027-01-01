import { Injectable } from '@nestjs/common';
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
  ): Promise<{ users: UserWithProfile[]; total: number }> {
    const [users, total] = await Promise.all([
      this.db.user.findMany({
        where: where(filter),
        include: withProfile,
        // `id` breaks ties so pages never repeat or skip a row.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
}
