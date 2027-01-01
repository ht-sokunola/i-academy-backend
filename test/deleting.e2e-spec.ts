import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import {
  AssessmentDistributionStatus,
  AssessmentStatus,
  CohortStatus,
  Role,
  TrackStatus,
  TutorStatus,
  UserStatus,
} from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  insertUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const MISSING = '0190a000-0000-7000-8000-000000000000';
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** What is not active can be deleted for good, unless other records depend on it. */
describe('Deleting', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;
  let tutor: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
    tutor = await createUser(ctx, Role.TUTOR);
  });

  const remove = (path: string, user = admin) =>
    request(ctx.http).delete(`/api/v1${path}`).set(auth(user.token));
  const track = (status: TrackStatus, name = 'Cloud') =>
    ctx.prisma.track.create({ data: { name, description: 'x', syllabus: [], status } });
  const cohort = (data: { status?: CohortStatus; acceptingApplications?: boolean } = {}) =>
    ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 7',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-09-01'),
        maxStudents: 30,
        ...data,
      },
    });
  const assessment = (n: number, data: object = {}) =>
    ctx.prisma.assessment.create({
      data: {
        id: id(n),
        courseType: 'cloud',
        difficulty: 'easy',
        questionType: 'mcq',
        variant: 'track',
        numQuestions: 1,
        estimatedDuration: 5,
        status: AssessmentStatus.READY,
        createdById: admin.id,
        ...data,
      },
    });

  it('deletes a track that is not active and not in use', async () => {
    const active = await track(TrackStatus.ACTIVE);
    const refused = await remove(`/tracks/${active.id}/permanent`).expect(409);
    expect(refused.body.message).toMatch(/Make it inactive first/);

    const used = await track(TrackStatus.INACTIVE, 'Used');
    const { id: cohortId } = await cohort();
    await ctx.prisma.cohortTrack.create({ data: { cohortId, trackId: used.id } });
    const inUse = await remove(`/tracks/${used.id}/permanent`).expect(409);
    expect(inUse.body.message).toMatch(/has 1 cohort\. Archive it instead\./);

    // A resource someone removed earlier is a hidden row, and does not hold the track.
    const draft = await track(TrackStatus.DRAFT, 'Draft');
    await ctx.prisma.resource.create({
      data: {
        title: 'Old',
        type: 'LINK',
        url: 'https://example.com',
        trackId: draft.id,
        createdById: admin.id,
        deletedAt: new Date(),
      },
    });
    await remove(`/tracks/${draft.id}/permanent`, tutor).expect(403);
    await remove(`/tracks/${draft.id}/permanent`).expect(200);
    await remove(`/tracks/${draft.id}/permanent`).expect(404);
    expect(await ctx.prisma.track.count()).toBe(2);
  });

  it('deletes a cohort nobody applied to or joined', async () => {
    const active = await cohort({ status: CohortStatus.ACTIVE });
    await remove(`/cohorts/${active.id}`).expect(409);
    const open = await cohort({ status: CohortStatus.UPCOMING, acceptingApplications: true });
    await remove(`/cohorts/${open.id}`).expect(409);

    const done = await cohort({ status: CohortStatus.COMPLETED });
    const student = await insertUser(ctx, Role.STUDENT);
    await ctx.prisma.student.update({
      where: { userId: student.id },
      data: { cohortId: done.id },
    });
    const inUse = await remove(`/cohorts/${done.id}`).expect(409);
    expect(inUse.body.message).toMatch(/has 1 student\./);

    const draft = await cohort();
    await remove(`/cohorts/${draft.id}`, tutor).expect(403);
    await remove(`/cohorts/${draft.id}`).expect(200);
    await remove(`/cohorts/${MISSING}`).expect(404);
    expect(await ctx.prisma.cohort.count()).toBe(3);
  });

  it('deletes a form that is switched off and unused', async () => {
    const form = (isActive: boolean) =>
      ctx.prisma.applicationForm.create({ data: { name: 'Apply', fields: [], isActive } });
    await remove(`/application-forms/${(await form(true)).id}`).expect(409);

    const used = await form(false);
    const { id: cohortId } = await cohort();
    await ctx.prisma.cohort.update({
      where: { id: cohortId },
      data: { applicationFormId: used.id },
    });
    await remove(`/application-forms/${used.id}`).expect(409);

    await remove(`/application-forms/${(await form(false)).id}`).expect(200);
    expect(await ctx.prisma.applicationForm.count()).toBe(2);
  });

  it('deletes an assessment that is not open and not taken, and says why it will not', async () => {
    await assessment(1);
    await assessment(2, { status: AssessmentStatus.GENERATING });
    await assessment(3);
    await ctx.prisma.assessmentDistribution.create({
      data: {
        id: id(31),
        assessmentId: id(3),
        title: 'Open',
        status: AssessmentDistributionStatus.ACTIVE,
      },
    });
    await assessment(4);
    await ctx.prisma.assessmentDistribution.create({
      data: { id: id(41), assessmentId: id(4), title: 'Draft' },
    });
    await assessment(5, { createdById: tutor.id });

    const list = async (user: TestUser) => {
      const res = await request(ctx.http).get('/api/v1/assessments').set(auth(user.token));
      const rows = res.body.data.assessments as {
        assessment_id: string;
        delete_blocked: string | null;
      }[];
      return Object.fromEntries(rows.map((r) => [r.assessment_id, r.delete_blocked]));
    };
    expect(await list(admin)).toEqual({
      [id(1)]: null,
      [id(2)]: 'Its questions are still being written.',
      [id(3)]: 'It is open to takers. Close it first.',
      [id(4)]: null,
      [id(5)]: null,
    });

    await remove(`/assessments/${id(2)}`).expect(409);
    await remove(`/assessments/${id(3)}`).expect(409);
    await remove(`/assessments/${id(1)}`, tutor).expect(404);
    await remove(`/assessments/${id(1)}`).expect(200);
    await remove(`/assessments/${id(4)}`).expect(200);
    await remove(`/assessments/${id(5)}`, tutor).expect(200);
    expect(await ctx.prisma.assessment.count()).toBe(2);
    expect(await ctx.prisma.assessmentDistribution.count()).toBe(1);
  });

  it('deletes a tutor who never started, with their account and files', async () => {
    const storage = ctx.app.get<MemoryObjectStorage>(ObjectStorage);
    const person = await insertUser(ctx, Role.TUTOR, { firstName: 'Bisi' });
    const row = await ctx.prisma.tutor.create({
      data: {
        userId: person.id,
        status: TutorStatus.ACTIVE,
        availabilities: { create: { dayOfWeek: 1, startTime: 540, endTime: 600 } },
        documents: { create: { fileKey: 'tutors/cv.pdf', fileName: 'cv.pdf' } },
      },
    });
    await storage.put('tutors/cv.pdf', Buffer.from('x'), 'application/pdf');
    await remove(`/tutors/${row.id}`).expect(409);
    await ctx.prisma.tutor.update({
      where: { id: row.id },
      data: { status: TutorStatus.INVITED },
    });

    const template = await ctx.prisma.notification.create({
      data: {
        id: id(9),
        title: 'x',
        message: 'x',
        type: 'info',
        priority: 'low',
        createdById: person.id,
        createdAt: new Date(),
      },
    });
    const kept = await remove(`/tutors/${row.id}`).expect(409);
    expect(kept.body.message).toMatch(/has 1 notification\. Keep it inactive/);
    await ctx.prisma.notification.delete({ where: { id: template.id } });

    await remove(`/tutors/${row.id}`).expect(200);
    expect(await ctx.prisma.user.count({ where: { id: person.id } })).toBe(0);
    expect(await ctx.prisma.profile.count({ where: { userId: person.id } })).toBe(0);
    expect(storage.files.has('tutors/cv.pdf')).toBe(false);
  });

  it('does not let an admin delete another admin through a tutor record', async () => {
    const other = await insertUser(ctx, Role.ADMIN);
    const row = await ctx.prisma.tutor.create({
      data: { userId: other.id, status: TutorStatus.INACTIVE },
    });
    await remove(`/tutors/${row.id}`).expect(403);
  });

  it('lets only the super admin delete an account, once it is not active', async () => {
    const person = await insertUser(ctx, Role.ADMIN);
    const path = `/users/${person.id}/permanent`;
    await remove(path).expect(403);
    await remove(path, superAdmin).expect(409);
    await ctx.prisma.user.update({
      where: { id: person.id },
      data: { status: UserStatus.INACTIVE },
    });
    await remove(path, superAdmin).expect(200);
    await remove(path, superAdmin).expect(404);
  });

  it('deletes a cancelled session that has no attendance', async () => {
    const meeting = (n: number, status: string, attended: boolean | null = null) =>
      ctx.prisma.meeting.create({
        data: {
          id: id(n),
          title: 'Class',
          meetingType: 'scheduled',
          status,
          startTime: new Date('2027-01-21T09:00:00Z'),
          endTime: new Date('2027-01-21T10:00:00Z'),
          timezone: 'Africa/Lagos',
          provider: 'zoom',
          providerMeetingId: String(n),
          joinUrl: 'https://example.com',
          organizerId: admin.id,
          organizerEmail: admin.email,
          organizerName: 'Admin',
          createdAt: new Date(),
          updatedAt: new Date(),
          participants: { create: { email: 'ada@example.com', role: 'attendee', attended } },
        },
      });
    await meeting(1, 'scheduled');
    await meeting(2, 'cancelled', true);
    await meeting(3, 'cancelled');
    await remove(`/meetings/${id(1)}/permanent`).expect(409);
    await remove(`/meetings/${id(2)}/permanent`).expect(409);
    const byTutor = await remove(`/meetings/${id(3)}/permanent`, tutor);
    expect([403, 404]).toContain(byTutor.status);
    await remove(`/meetings/${id(3)}/permanent`).expect(200);
    expect(await ctx.prisma.meeting.count()).toBe(2);
  });
});
