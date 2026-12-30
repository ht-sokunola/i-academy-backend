import { Injectable } from '@nestjs/common';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import type { Prisma } from '../../generated/prisma/client';
import { Role } from '../../generated/prisma/enums';

/** How the caller relates to a student: an admin, someone who teaches their track, or the student. */
export type StudentRelation = 'admin' | 'teacher' | 'self';

export interface StudentRef {
  id: string;
  userId: string;
  trackId: string | null;
  cohortId: string | null;
}

export const studentNotFound = () => DomainError.notFound('Student not found');

/** Students on a track this user teaches. */
export const taughtBy = (userId: string): Prisma.StudentWhereInput => ({
  track: { tutors: { some: { tutor: { userId } } } },
});

export const isTeacher = (user: AuthenticatedUser) =>
  user.role === Role.TRAINER || user.role === Role.TUTOR;

/** Finds a student by their id or their user id, and decides what the caller may do with them. */
@Injectable()
export class StudentAccess extends PrismaRepository {
  /** The portal addresses a student by student id on staff pages and by user id on their own. */
  async find(idOrUserId: string): Promise<StudentRef> {
    const student = await this.db.student.findFirst({
      where: { OR: [{ id: idOrUserId }, { userId: idOrUserId }] },
      select: { id: true, userId: true, trackId: true, cohortId: true },
    });
    if (!student) throw studentNotFound();
    return student;
  }

  async relation(student: StudentRef, user: AuthenticatedUser): Promise<StudentRelation | null> {
    if (ADMIN_ROLES.includes(user.role)) return 'admin';
    if (student.userId === user.id) return 'self';
    if (!isTeacher(user) || !student.trackId) return null;
    const teaches = await this.db.trackTutor.count({
      where: { trackId: student.trackId, tutor: { userId: user.id } },
    });
    return teaches > 0 ? 'teacher' : null;
  }

  /**
   * The student, if the caller is one of `allowed` for them. Anyone else gets "not found", so
   * student ids cannot be probed.
   */
  async open(
    idOrUserId: string,
    user: AuthenticatedUser,
    allowed: readonly StudentRelation[],
  ): Promise<{ student: StudentRef; relation: StudentRelation }> {
    const student = await this.find(idOrUserId);
    const relation = await this.relation(student, user);
    if (!relation) throw studentNotFound();
    if (!allowed.includes(relation)) {
      throw DomainError.forbidden('You cannot do this for this student.');
    }
    return { student, relation };
  }
}
