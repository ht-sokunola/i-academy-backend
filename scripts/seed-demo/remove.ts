/**
 * Takes the demo data out again, in one transaction.
 *
 * What goes: the demo accounts (the exact addresses in `ALL_DEMO_EMAILS`), the seeded cohorts,
 * tracks, courses and application form (by their ids, which only the seed can have made), and
 * what cannot outlive them: anything made by a demo account or inside a seeded cohort or track
 * since (a meeting a demo tutor scheduled, a notification sent to the demo cohort, an attempt
 * a demo student made).
 *
 * What stays: everything else. If a row that is not demo data still points at demo data (a
 * real student placed in a seeded cohort, a real application reviewed by the demo admin), the
 * database refuses the delete, nothing is removed, and the error says which link is in the way.
 */
import { Prisma, PrismaClient } from '../../src/generated/prisma/client';
import { ALL_DEMO_EMAILS, APPLICANTS, COHORTS, demoId, STUDENTS, TRACKS } from './data';

export interface RemoveResult {
  /** Rows removed, by table, counted before and after. Tables that lost nothing are left out. */
  removed: Record<string, number>;
}

/** Non-demo data still depends on demo data, so nothing was removed. */
export class DemoRemovalBlockedError extends Error {
  constructor(detail: string) {
    super(
      'Nothing was removed: data that is not demo data still refers to the demo data ' +
        `(${detail}). Move or delete that first, then run --remove again.`,
    );
    this.name = 'DemoRemovalBlockedError';
  }
}

async function tableCounts(tx: Prisma.TransactionClient): Promise<Map<string, number>> {
  const tables = await tx.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'
    ORDER BY tablename`;
  const counts = new Map<string, number>();
  for (const { tablename } of tables) {
    // Table names come from the catalogue, not from input.
    const rows = await tx.$queryRawUnsafe<{ count: number }[]>(
      `SELECT COUNT(*)::int AS count FROM "${tablename.replace(/"/g, '""')}"`,
    );
    counts.set(tablename, rows[0].count);
  }
  return counts;
}

export async function removeDemo(prisma: PrismaClient): Promise<RemoveResult> {
  try {
    return await prisma.$transaction((tx) => erase(tx), { maxWait: 15_000, timeout: 120_000 });
  } catch (error) {
    const known = error as { code?: string; meta?: Record<string, unknown>; message?: string };
    const text = `${known.code ?? ''} ${known.message ?? ''}`;
    if (known.code === 'P2003' || /foreign key constraint|23503/i.test(text)) {
      const constraint = known.meta?.constraint ?? known.meta?.field_name;
      throw new DemoRemovalBlockedError(
        typeof constraint === 'string' ? `link ${constraint}` : (known.message ?? 'a foreign key'),
      );
    }
    throw error;
  }
}

async function erase(tx: Prisma.TransactionClient): Promise<RemoveResult> {
  const before = await tableCounts(tx);

  const cohortIds = COHORTS.map((cohort) => demoId(`cohort:${cohort.key}`));
  const trackIds = TRACKS.map((track) => demoId(`track:${track.key}`));
  const courseIds = TRACKS.map((track) => demoId(`course:${track.key}`));
  const formId = demoId('form');
  const seededApplications = [...STUDENTS, ...APPLICANTS].map((person) =>
    demoId(`application:${person.email}`),
  );

  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
  const userIds = ids(
    await tx.user.findMany({ where: { email: { in: ALL_DEMO_EMAILS } }, select: { id: true } }),
  );
  const studentIds = ids(
    await tx.student.findMany({ where: { userId: { in: userIds } }, select: { id: true } }),
  );
  const tutorIds = ids(
    await tx.tutor.findMany({ where: { userId: { in: userIds } }, select: { id: true } }),
  );
  const applicationIds = ids(
    await tx.application.findMany({
      where: {
        OR: [{ id: { in: seededApplications } }, { applicantEmail: { in: ALL_DEMO_EMAILS } }],
      },
      select: { id: true },
    }),
  );
  const assessmentIds = ids(
    await tx.assessment.findMany({
      where: {
        OR: [
          { id: { in: [demoId('assessment:track'), demoId('assessment:entry')] } },
          { cohortId: { in: cohortIds } },
          { trackId: { in: trackIds } },
          { createdById: { in: userIds } },
        ],
      },
      select: { id: true },
    }),
  );
  const meetingIds = ids(
    await tx.meeting.findMany({
      where: {
        OR: [
          { cohortId: { in: cohortIds } },
          { trackId: { in: trackIds } },
          { organizerId: { in: userIds } },
        ],
      },
      select: { id: true },
    }),
  );

  // Rows that are not demo data but point at it. Most of these links are "set to empty when
  // the other side goes", so the database would quietly edit them; stop here instead.
  const notDemoStudent = { id: { notIn: studentIds } };
  const notDemoApplication = { id: { notIn: applicationIds } };
  const inTheWay: [string, number][] = [
    [
      'student(s) placed in a seeded cohort or track',
      await tx.student.count({
        where: {
          ...notDemoStudent,
          OR: [{ cohortId: { in: cohortIds } }, { trackId: { in: trackIds } }],
        },
      }),
    ],
    [
      'application(s) from other people to a seeded cohort, track or form',
      await tx.application.count({
        where: {
          ...notDemoApplication,
          OR: [
            { cohortId: { in: cohortIds } },
            { trackId: { in: trackIds } },
            { applicationFormId: formId },
          ],
        },
      }),
    ],
    [
      'application(s) from other people reviewed by a demo account',
      await tx.application.count({
        where: { ...notDemoApplication, reviewerId: { in: userIds } },
      }),
    ],
    [
      'cohort(s) using the seeded application form',
      await tx.cohort.count({ where: { id: { notIn: cohortIds }, applicationFormId: formId } }),
    ],
    [
      'assessment distribution(s) of other assessments aimed at a seeded cohort or track',
      await tx.assessmentDistribution.count({
        where: {
          assessmentId: { notIn: assessmentIds },
          OR: [{ cohortId: { in: cohortIds } }, { trackId: { in: trackIds } }],
        },
      }),
    ],
  ];
  const blockers = inTheWay.filter(([, count]) => count > 0);
  if (blockers.length) {
    throw new DemoRemovalBlockedError(
      blockers.map(([what, count]) => `${count} ${what}`).join('; '),
    );
  }

  // Meetings (their participants go with them), and demo people invited to other meetings.
  await tx.meetingAttendanceSetting.deleteMany({ where: { scopeKey: { in: meetingIds } } });
  await tx.meeting.deleteMany({ where: { id: { in: meetingIds } } });
  await tx.meetingParticipant.deleteMany({
    where: { OR: [{ userId: { in: userIds } }, { email: { in: ALL_DEMO_EMAILS } }] },
  });

  // Notifications (inbox copies go with them).
  await tx.notification.deleteMany({
    where: { OR: [{ createdById: { in: userIds } }, { cohortId: { in: cohortIds } }] },
  });

  // Assessments: scores and attempts first, because an assessment cannot go while they exist.
  const assignmentIds = ids(
    await tx.assessmentAssignment.findMany({
      where: {
        OR: [
          { assessmentId: { in: assessmentIds } },
          { userId: { in: userIds } },
          { applicationId: { in: applicationIds } },
          { email: { in: ALL_DEMO_EMAILS } },
        ],
      },
      select: { id: true },
    }),
  );
  const distributionIds = ids(
    await tx.assessmentDistribution.findMany({
      where: { assessmentId: { in: assessmentIds } },
      select: { id: true },
    }),
  );
  const sessionIds = ids(
    await tx.assessmentSession.findMany({
      where: {
        OR: [{ assessmentId: { in: assessmentIds } }, { assignmentId: { in: assignmentIds } }],
      },
      select: { id: true },
    }),
  );
  await tx.assessmentScore.deleteMany({
    where: {
      OR: [
        { assessmentId: { in: assessmentIds } },
        { assignmentId: { in: assignmentIds } },
        { sessionId: { in: sessionIds } },
      ],
    },
  });
  await tx.assessmentTask.deleteMany({
    where: {
      OR: [
        { assessmentId: { in: assessmentIds } },
        { distributionId: { in: distributionIds } },
        { sessionId: { in: sessionIds } },
      ],
    },
  });
  await tx.assessmentSession.deleteMany({ where: { id: { in: sessionIds } } });
  await tx.assessmentAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await tx.assessmentDistribution.deleteMany({ where: { id: { in: distributionIds } } });
  await tx.assessment.deleteMany({ where: { id: { in: assessmentIds } } });

  await tx.resource.deleteMany({
    where: { OR: [{ trackId: { in: trackIds } }, { createdById: { in: userIds } }] },
  });

  // Course records, then the students themselves.
  const ofDemoEnrollment = {
    enrollment: { OR: [{ studentId: { in: studentIds } }, { courseId: { in: courseIds } }] },
  };
  await tx.attendanceRecord.deleteMany({ where: ofDemoEnrollment });
  await tx.progressSnapshot.deleteMany({ where: ofDemoEnrollment });
  await tx.enrollment.deleteMany({ where: ofDemoEnrollment.enrollment });
  await tx.courseModule.deleteMany({ where: { courseId: { in: courseIds } } });
  await tx.course.deleteMany({ where: { id: { in: courseIds } } });
  await tx.emergencyContact.deleteMany({ where: { studentId: { in: studentIds } } });
  await tx.studentDocument.deleteMany({ where: { studentId: { in: studentIds } } });
  // A certificate issued to a demo graduate since the seed cannot outlive the student. One a
  // demo admin issued to a real student is not touched, and stops that account being deleted.
  await tx.certificate.deleteMany({ where: { studentId: { in: studentIds } } });
  await tx.student.deleteMany({ where: { id: { in: studentIds } } });

  // Applications by demo applicants. Anyone else's application to a seeded cohort is not
  // touched, and stops the cohort being deleted further down.
  await tx.applicationNote.deleteMany({
    where: { OR: [{ applicationId: { in: applicationIds } }, { authorId: { in: userIds } }] },
  });
  await tx.applicationDocument.deleteMany({ where: { applicationId: { in: applicationIds } } });
  await tx.application.deleteMany({ where: { id: { in: applicationIds } } });
  await tx.applicationNonceToken.deleteMany({
    where: { OR: [{ userId: { in: userIds } }, { cohortId: { in: cohortIds } }, { formId }] },
  });
  await tx.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });

  await tx.tutorAvailability.deleteMany({ where: { tutorId: { in: tutorIds } } });
  await tx.tutorDocument.deleteMany({ where: { tutorId: { in: tutorIds } } });
  await tx.tutor.deleteMany({ where: { id: { in: tutorIds } } });

  await tx.emailMessage.deleteMany({ where: { sentById: { in: userIds } } });
  await tx.emailTemplate.deleteMany({ where: { createdById: { in: userIds } } });

  // The accounts: sessions, inbox copies and notification preferences go with them.
  await tx.profile.deleteMany({ where: { userId: { in: userIds } } });
  await tx.user.deleteMany({ where: { id: { in: userIds } } });

  await tx.cohort.deleteMany({ where: { id: { in: cohortIds } } });
  await tx.track.deleteMany({ where: { id: { in: trackIds } } });
  await tx.applicationForm.deleteMany({ where: { id: formId } });

  const after = await tableCounts(tx);
  const removed: Record<string, number> = {};
  for (const [table, count] of before) {
    const gone = count - (after.get(table) ?? 0);
    if (gone > 0) removed[table] = gone;
  }
  return { removed };
}
