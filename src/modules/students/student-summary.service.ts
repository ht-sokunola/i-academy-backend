import { Injectable } from '@nestjs/common';
import { type PageQueryDto, pagination } from '../../common/dto/pagination.dto';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { EnrollmentStatus } from '../../generated/prisma/enums';
import type { StudentSummaryDto } from './students.responses';
import type { ListStudentsQueryDto } from './students.dto';

export const studentSummaryInclude = {
  user: { include: { profile: true } },
  cohort: { select: { id: true, name: true, status: true, startDate: true, endDate: true } },
  track: { select: { id: true, name: true, status: true } },
  enrollments: {
    include: {
      course: { select: { id: true, code: true, title: true } },
      progress: { orderBy: { recordedAt: 'desc' } },
    },
    orderBy: { startDate: 'desc' },
  },
} satisfies Prisma.StudentInclude;

type StudentRow = Prisma.StudentGetPayload<{ include: typeof studentSummaryInclude }>;
type Names = { firstName: string; lastName: string; phone: string | null };

export type StudentSummary = Awaited<ReturnType<StudentSummaryService['present']>>;

type Sort = NonNullable<ListStudentsQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.StudentOrderByWithRelationInput> = {
  name: (firstName) => ({ user: { profile: { firstName } } }),
  studentNumber: (studentNumber) => ({ studentNumber }),
  cohort: (name) => ({ cohort: { name } }),
  track: (name) => ({ track: { name } }),
  status: (status) => ({ status }),
  enrollmentDate: (enrollmentDate) => ({ enrollmentDate }),
};

/** The student as lists show them: who they are, where they are placed and how far along. */
@Injectable()
export class StudentSummaryService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly storage: ObjectStorage,
  ) {
    super(txHost);
  }

  async list(
    where: Prisma.StudentWhereInput,
    query: PageQueryDto & { sort?: Sort; order?: SortOrder },
  ) {
    const [rows, total] = await Promise.all([
      this.db.student.findMany({
        where,
        include: studentSummaryInclude,
        orderBy: sortedBy<Sort, Prisma.StudentOrderByWithRelationInput>(
          { sort: query.sort, order: query.order ?? 'asc' },
          SORT,
          [{ createdAt: 'desc' }, { id: 'desc' }],
        ),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.student.count({ where }),
    ]);
    const names = await this.namesFromApplications(rows);
    return {
      students: await Promise.all(rows.map((row) => this.present(row, names.get(row.user.email)))),
      pagination: pagination(query, total),
    };
  }

  /**
   * The newest `limit` students matching `where` as flat rows, and how many match in all. Only
   * what a spreadsheet needs is read, so thousands of rows stay cheap.
   */
  async exportRows(where: Prisma.StudentWhereInput, limit: number) {
    const [rows, total] = await Promise.all([
      this.db.student.findMany({
        where,
        select: {
          id: true,
          studentNumber: true,
          status: true,
          enrollmentDate: true,
          user: {
            select: {
              email: true,
              profile: { select: { firstName: true, lastName: true, phone: true } },
            },
          },
          cohort: { select: { name: true } },
          track: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      }),
      this.db.student.count({ where }),
    ]);
    const names = await this.namesFromApplications(rows);
    return {
      total,
      rows: rows.map((row) => {
        const profile = row.user.profile;
        const fallback = names.get(row.user.email);
        return {
          id: row.id,
          studentNumber: row.studentNumber,
          firstName: profile?.firstName || fallback?.firstName || null,
          lastName: profile?.lastName || fallback?.lastName || null,
          email: row.user.email,
          phone: profile?.phone ?? fallback?.phone ?? null,
          status: row.status,
          cohort: row.cohort?.name ?? null,
          track: row.track?.name ?? null,
          enrollmentDate: row.enrollmentDate.toISOString(),
        };
      }),
    };
  }

  /**
   * A student made from an application may have no profile yet. The list shows the name they
   * applied with meanwhile; it does not write one.
   */
  async namesFromApplications(
    rows: { user: { email: string; profile: { firstName: string } | null } }[],
  ): Promise<Map<string, Names>> {
    const emails = rows.filter((row) => !row.user.profile?.firstName).map((row) => row.user.email);
    if (!emails.length) return new Map();
    const applications = await this.db.application.findMany({
      where: { applicantEmail: { in: emails } },
      select: { applicantEmail: true, firstName: true, lastName: true, phone: true },
      orderBy: [{ applicantEmail: 'asc' }, { submittedAt: 'desc' }],
      distinct: ['applicantEmail'],
    });
    return new Map(applications.map((a) => [a.applicantEmail, a]));
  }

  async present(student: StudentRow, fallback?: Names): Promise<StudentSummaryDto> {
    const { user } = student;
    const profile = user.profile;
    return {
      id: student.id,
      studentNumber: student.studentNumber,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        status: user.status,
        firstName: profile?.firstName || fallback?.firstName || null,
        lastName: profile?.lastName || fallback?.lastName || null,
        phone: profile?.phone ?? fallback?.phone ?? null,
        avatarUrl: profile?.avatarKey
          ? await this.storage.signedUrl(profile.avatarKey, DOCUMENT_URL_TTL_SECONDS)
          : null,
      },
      cohort: student.cohort
        ? {
            ...student.cohort,
            startDate: student.cohort.startDate.toISOString(),
            endDate: student.cohort.endDate.toISOString(),
          }
        : null,
      track: student.track,
      enrollmentDate: student.enrollmentDate.toISOString(),
      status: student.status,
      progress: progressSummary(student.enrollments),
      createdAt: student.createdAt.toISOString(),
      updatedAt: student.updatedAt.toISOString(),
    };
  }
}

function progressSummary(enrollments: StudentRow['enrollments']) {
  const snapshots = enrollments.flatMap((enrollment) => enrollment.progress);
  const scores = snapshots.flatMap((snapshot) => (snapshot.score === null ? [] : [snapshot.score]));
  const latest = snapshots.reduce<(typeof snapshots)[number] | null>(
    (newest, snapshot) => (!newest || snapshot.recordedAt > newest.recordedAt ? snapshot : newest),
    null,
  );
  return {
    enrollmentCount: enrollments.length,
    completedCount: enrollments.filter((e) => e.status === EnrollmentStatus.COMPLETED).length,
    latestMilestone: latest?.milestone ?? null,
    latestMilestoneStatus: latest?.status ?? null,
    averageScore: scores.length
      ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10
      : null,
    enrollments: enrollments.map((enrollment) => {
      const last = enrollment.progress[0];
      return {
        id: enrollment.id,
        course: enrollment.course,
        status: enrollment.status,
        startDate: enrollment.startDate.toISOString(),
        completionDate: enrollment.completionDate?.toISOString() ?? null,
        progressCount: enrollment.progress.length,
        latestProgress: last
          ? {
              milestone: last.milestone,
              status: last.status,
              score: last.score,
              recordedAt: last.recordedAt.toISOString(),
            }
          : null,
      };
    }),
  };
}
