import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import type { Prisma } from '../../generated/prisma/client';
import { TutorStatus } from '../../generated/prisma/enums';

const accountInclude = {
  profile: true,
  student: { select: { id: true, status: true } },
  tutor: { select: { id: true, status: true } },
} satisfies Prisma.UserInclude;

export type UserAccount = Prisma.UserGetPayload<{ include: typeof accountInclude }>;

@Injectable()
export class UserAccountRepository extends PrismaRepository {
  findById(id: string): Promise<UserAccount | null> {
    return this.db.user.findUnique({ where: { id }, include: accountInclude });
  }

  /** Emails were stored as typed by the old API, so the match ignores case. */
  findByEmail(email: string): Promise<UserAccount | null> {
    return this.db.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: accountInclude,
    });
  }

  create(data: Prisma.UserUncheckedCreateInput): Promise<UserAccount> {
    return this.db.user.create({ data, include: accountInclude });
  }

  update(id: string, data: Prisma.UserUncheckedUpdateInput) {
    return this.db.user.update({ where: { id }, data });
  }

  /** An invited tutor who has chosen a password is no longer just invited. */
  async markTutorJoined(userId: string): Promise<void> {
    await this.db.tutor.updateMany({
      where: { userId, status: TutorStatus.INVITED },
      data: { status: TutorStatus.ACTIVE },
    });
  }

  /** Adds one failed attempt atomically and returns the new count. */
  async incrementFailedAttempts(id: string): Promise<number> {
    const user = await this.db.user.update({
      where: { id },
      data: { failedLoginAttempts: { increment: 1 } },
      select: { failedLoginAttempts: true },
    });
    return user.failedLoginAttempts;
  }
}
