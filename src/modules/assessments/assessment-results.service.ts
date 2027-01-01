import { Injectable } from '@nestjs/common';
import { pagination } from '../../common/dto/pagination.dto';
import { emptyLast, sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { Prisma } from '../../generated/prisma/client';
import { distributionScope } from './access';
import type { ListPersonResultsQueryDto, ListResultsQueryDto } from './assessments.dto';
import { round2 } from './scoring';

interface Totals {
  id: string;
  assigned: number;
  taken: number;
  passed: number;
  average: number;
  last_result_at: Date | null;
}

/** Each way to sort the results, as SQL over the grouped rows. */
const SORT: Record<NonNullable<ListResultsQueryDto['sort']>, Prisma.Sql> = {
  title: Prisma.sql`LOWER(d."title")`,
  assessment: Prisma.sql`LOWER(s."course_type")`,
  taken: Prisma.sql`COUNT(a."best_score")`,
  average: Prisma.sql`AVG(a."best_score")`,
  passRate: Prisma.sql`COUNT(*) FILTER (WHERE a."passed")::float / COUNT(a."best_score")`,
  lastResultAt: Prisma.sql`MAX(a."completed_at")`,
};

const PERSON_SORT: Record<
  NonNullable<ListPersonResultsQueryDto['sort']>,
  (order: SortOrder) => Prisma.AssessmentAssignmentOrderByWithRelationInput
> = {
  name: (name) => ({ name }),
  score: (bestScore) => ({ bestScore }),
  attempts: (attemptsUsed) => ({ attemptsUsed }),
  completedAt: (order) => ({ completedAt: emptyLast(order) }),
};

const percent = (part: number, whole: number) => (whole ? round2((part / whole) * 100) : 0);

/**
 * How each distribution of each assessment went. A person counts once, with their best score, as
 * in the distribution's own details; anyone without a mark yet counts as assigned only.
 */
@Injectable()
export class AssessmentResultsService extends PrismaRepository {
  async list(query: ListResultsQueryDto, user: AuthenticatedUser) {
    const contains = { contains: query.search, mode: 'insensitive' as const };
    const matching = await this.db.assessmentDistribution.findMany({
      where: {
        AND: [
          distributionScope(user),
          query.search
            ? {
                OR: [
                  { title: contains },
                  { cohort: { name: contains } },
                  { track: { name: contains } },
                  { assessment: { courseType: contains } },
                ],
              }
            : {},
        ],
        cohortId: query.cohortId,
        trackId: query.trackId,
        assessmentId: query.assessmentId,
        status: query.status,
        assessment: query.variant ? { variant: query.variant } : undefined,
        assignments: { some: { bestScore: { not: null } } },
      },
      select: { id: true },
    });
    const ids = matching.map((row) => row.id);
    const direction = query.order === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    const order = query.sort
      ? Prisma.sql`${SORT[query.sort]} ${direction}, d."id"`
      : Prisma.sql`MAX(a."completed_at") DESC NULLS LAST, d."id"`;

    const [totals, overall] = await Promise.all([
      this.db.$queryRaw<Totals[]>`
        SELECT d."id",
               COUNT(*)::int AS assigned,
               COUNT(a."best_score")::int AS taken,
               COUNT(*) FILTER (WHERE a."passed")::int AS passed,
               AVG(a."best_score")::float AS average,
               MAX(a."completed_at") AS last_result_at
        FROM "assessment_distributions" d
        JOIN "assessments" s ON s."id" = d."assessment_id"
        JOIN "assessment_assignments" a ON a."distribution_id" = d."id"
        WHERE d."id" = ANY(${ids}::uuid[])
        GROUP BY d."id", s."id"
        ORDER BY ${order}
        LIMIT ${query.limit} OFFSET ${query.skip}`,
      this.db.assessmentAssignment.aggregate({
        where: { distributionId: { in: ids }, bestScore: { not: null } },
        _count: { _all: true },
        _avg: { bestScore: true },
      }),
    ]);
    const [passed, rows] = await Promise.all([
      this.db.assessmentAssignment.count({ where: { distributionId: { in: ids }, passed: true } }),
      this.db.assessmentDistribution.findMany({
        where: { id: { in: totals.map((row) => row.id) } },
        select: {
          id: true,
          title: true,
          status: true,
          passingScore: true,
          cohort: { select: { id: true, name: true } },
          track: { select: { id: true, name: true } },
          assessment: {
            select: { id: true, courseType: true, variant: true, difficulty: true },
          },
        },
      }),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const taken = overall._count._all;
    return {
      results: totals.flatMap((total) => {
        const row = byId.get(total.id);
        if (!row) return [];
        return [
          {
            ...row,
            assigned: total.assigned,
            taken: total.taken,
            passed: total.passed,
            average: round2(total.average),
            passRate: percent(total.passed, total.taken),
            lastResultAt: total.last_result_at?.toISOString() ?? null,
          },
        ];
      }),
      pagination: pagination(query, ids.length),
      summary: {
        taken,
        average: round2(overall._avg.bestScore ?? 0),
        passRate: percent(passed, taken),
      },
    };
  }

  /** Each person who has a mark on one distribution. */
  async people(id: string, query: ListPersonResultsQueryDto, user: AuthenticatedUser) {
    const visible = await this.db.assessmentDistribution.count({
      where: { AND: [{ id }, distributionScope(user)] },
    });
    if (!visible) throw DomainError.notFound('Distribution not found');
    const contains = { contains: query.search, mode: 'insensitive' as const };
    const where: Prisma.AssessmentAssignmentWhereInput = {
      distributionId: id,
      bestScore: { not: null },
      // Empty reads as not passed.
      ...(query.passed === undefined
        ? {}
        : query.passed
          ? { passed: true }
          : { NOT: { passed: true } }),
      ...(query.search ? { OR: [{ name: contains }, { email: contains }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.assessmentAssignment.findMany({
        where,
        orderBy: sortedBy(query, PERSON_SORT, [{ completedAt: emptyLast('desc') }, { id: 'desc' }]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.assessmentAssignment.count({ where }),
    ]);
    return {
      people: rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        attempts: row.attemptsUsed,
        score: row.bestScore,
        latestScore: row.latestScore,
        passed: row.passed === true,
        completedAt: row.completedAt?.toISOString() ?? null,
      })),
      pagination: pagination(query, total),
    };
  }
}
