import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import {
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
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

const NOW = '2027-01-20T12:00:00+01:00';
const MISSING = '0190a000-0000-7000-8000-000000000000';
const PDF = Buffer.from('%PDF-1.4 a small document').toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');

describe('Students', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let admin: TestUser;
  let tutor: TestUser;
  let ada: TestUser;
  let bola: TestUser;
  let adaId: string;
  let bolaId: string;
  let cyber: string;
  let cloud: string;
  let cohortId: string;
  let enrollmentId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
    storage = ctx.app.get(ObjectStorage);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    storage.files.clear();
    admin = await createUser(ctx, Role.ADMIN);
    const track = (name: string) =>
      ctx.prisma.track.create({
        data: { name, description: `${name} track`, status: TrackStatus.ACTIVE, syllabus: [] },
      });
    cyber = (await track('Cybersecurity')).id;
    cloud = (await track('Cloud')).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: [{ trackId: cyber }, { trackId: cloud }] },
        },
      })
    ).id;
    // The tutor teaches Cybersecurity only.
    tutor = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber, role: 'Lead' } } },
    });
    ada = await createUser(ctx, Role.STUDENT, 'ada@example.com');
    bola = await createUser(ctx, Role.STUDENT, 'bola@example.com');
    const place = async (user: TestUser, trackId: string, status: StudentStatus) =>
      (
        await ctx.prisma.student.update({
          where: { userId: user.id },
          data: { cohortId, trackId, status },
        })
      ).id;
    adaId = await place(ada, cyber, StudentStatus.ENROLLED);
    bolaId = await place(bola, cloud, StudentStatus.ONBOARDING);
    const course = await ctx.prisma.course.create({ data: { code: 'SEC101', title: 'Networks' } });
    enrollmentId = (
      await ctx.prisma.enrollment.create({
        data: { studentId: adaId, courseId: course.id, startDate: new Date('2027-03-01') },
      })
    ).id;
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const url = (id: string, rest = '') => `/api/v1/students/${id}${rest}`;

  describe('reading', () => {
    it('lists everyone for admins and only their tracks for tutors, with counts', async () => {
      const all = await api().get('/api/v1/students').set(as(admin)).expect(200);
      expect(all.body.pagination.total).toBe(2);
      expect(all.body.stats).toEqual({ ENROLLED: 1, ONBOARDING: 1 });
      expect(all.body.data[0]).toMatchObject({
        user: { firstName: 'Kemi', lastName: 'Adebayo' },
        cohort: { name: 'Cohort 7' },
        progress: { enrollmentCount: expect.any(Number) },
      });

      const filtered = await api()
        .get(`/api/v1/students?status=ONBOARDING&cohortId=${cohortId}`)
        .set(as(admin))
        .expect(200);
      expect(filtered.body.data.map((row: { id: string }) => row.id)).toEqual([bolaId]);
      // The counts ignore the status filter.
      expect(filtered.body.stats).toEqual({ ENROLLED: 1, ONBOARDING: 1 });
      const found = await api().get('/api/v1/students?search=BOLA@').set(as(admin)).expect(200);
      expect(found.body.data).toHaveLength(1);

      const taught = await api().get('/api/v1/students').set(as(tutor)).expect(200);
      expect(taught.body.data.map((row: { id: string }) => row.id)).toEqual([adaId]);
      expect(taught.body.stats).toEqual({ ENROLLED: 1 });

      await api().get('/api/v1/students').set(as(ada)).expect(403);
      await api().get('/api/v1/students').expect(401);
    });

    it('opens a student to admins, their teachers and themselves, by either id', async () => {
      const byId = await api().get(url(adaId)).set(as(admin)).expect(200);
      const byUser = await api().get(url(ada.id)).set(as(ada)).expect(200);
      expect(byUser.body.data.id).toBe(byId.body.data.id);
      expect(byId.body.data).toMatchObject({
        id: adaId,
        status: 'ENROLLED',
        track: { name: 'Cybersecurity' },
        emergencyContacts: [],
        documents: [],
      });

      await api().get(url(adaId)).set(as(tutor)).expect(200);
      // Another student, or a tutor of another track, learns nothing.
      await api().get(url(adaId)).set(as(bola)).expect(404);
      await api().get(url(bolaId)).set(as(tutor)).expect(404);
      await api().get(url(MISSING)).set(as(admin)).expect(404);

      const enrollments = await api().get(url(ada.id, '/enrollments')).set(as(ada)).expect(200);
      expect(enrollments.body.data).toEqual([
        expect.objectContaining({
          id: enrollmentId,
          course: expect.objectContaining({ code: 'SEC101' }),
        }),
      ]);
      await api().get(url(adaId, '/enrollments')).set(as(bola)).expect(404);
    });
  });

  describe('creating and changing', () => {
    it('makes a user a student once, on a track their cohort offers', async () => {
      const user = await insertUser(ctx, Role.STUDENT, { withoutStudentRecord: true });
      const body = {
        userId: user.id,
        studentNumber: 'HTA/2027/000050',
        enrollmentDate: '2027-01-20',
        cohortId,
        trackId: cyber,
        emergencyContacts: [{ name: 'Chidi', relationship: 'Brother', phone: '08031111111' }],
      };
      const other = await ctx.prisma.track.create({
        data: { name: 'Data', description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
      });
      const off = await api()
        .post('/api/v1/students')
        .set(as(admin))
        .send({ ...body, trackId: other.id })
        .expect(400);
      expect(off.body.field).toBe('trackId');
      await api()
        .post('/api/v1/students')
        .set(as(admin))
        .send({ ...body, userId: MISSING })
        .expect(400);

      const res = await api().post('/api/v1/students').set(as(admin)).send(body).expect(201);
      expect(res.body.data).toMatchObject({
        studentNumber: 'HTA/2027/000050',
        status: 'ENROLLED',
        emergencyContacts: [{ name: 'Chidi', email: null }],
      });
      const again = await api().post('/api/v1/students').set(as(admin)).send(body).expect(409);
      expect(again.body.field).toBe('userId');
      const next = await insertUser(ctx, Role.STUDENT, { withoutStudentRecord: true });
      const taken = await api()
        .post('/api/v1/students')
        .set(as(admin))
        .send({ ...body, userId: next.id })
        .expect(409);
      expect(taken.body.field).toBe('studentNumber');
      await api().post('/api/v1/students').set(as(tutor)).send(body).expect(403);
    });

    it('lets an admin change anything and a student only their emergency contacts', async () => {
      await ctx.prisma.user.update({
        where: { id: bola.id },
        data: { status: UserStatus.PENDING },
      });
      const enrolled = await api()
        .patch(url(bolaId))
        .set(as(admin))
        .send({ status: 'ENROLLED', graduationDate: '2027-09-01', extras: { shirt: 'M' } })
        .expect(200);
      expect(enrolled.body.data).toMatchObject({
        status: 'ENROLLED',
        graduationDate: '2027-09-01T00:00:00.000Z',
        extras: { shirt: 'M' },
      });
      // Enrolling is what lets a waiting applicant in.
      const account = await ctx.prisma.user.findUniqueOrThrow({ where: { id: bola.id } });
      expect(account.status).toBe(UserStatus.ACTIVE);

      const contacts = [
        {
          name: '<b>Ngozi</b>',
          relationship: 'Mother',
          phone: '08032222222',
          email: 'N@Example.com',
        },
      ];
      const own = await api()
        .patch(url(ada.id))
        .set(as(ada))
        .send({ emergencyContacts: contacts })
        .expect(200);
      expect(own.body.data.emergencyContacts).toEqual([
        expect.objectContaining({ name: 'Ngozi', email: 'n@example.com' }),
      ]);
      await api().patch(url(ada.id)).set(as(ada)).send({ status: 'GRADUATED' }).expect(403);
      await api().patch(url(bolaId)).set(as(ada)).send({ emergencyContacts: [] }).expect(404);
      await api().patch(url(adaId)).set(as(tutor)).send({ status: 'WITHDRAWN' }).expect(403);
      const stored = await ctx.prisma.student.findUniqueOrThrow({ where: { id: adaId } });
      expect(stored.status).toBe(StudentStatus.ENROLLED);
    });

    it('imports past graduates row by row', async () => {
      const res = await api()
        .post('/api/v1/students/import')
        .set(as(admin))
        .send({
          cohortId,
          students: [
            { firstName: 'Tolu', lastName: 'Ade', email: 'Tolu@Example.com', track: 'cloud ' },
            { firstName: 'Kemi', lastName: 'Adebayo', email: 'ada@example.com', track: 'Cloud' },
            { firstName: 'Uche', lastName: 'Eze', email: 'uche@example.com', track: 'Robotics' },
          ],
        })
        .expect(200);
      expect(res.body.data).toEqual({
        created: 1,
        skipped: 1,
        errors: [{ email: 'uche@example.com', reason: 'Track "Robotics" not found' }],
      });
      const graduate = await ctx.prisma.student.findFirstOrThrow({
        where: { user: { email: 'tolu@example.com' } },
        include: { user: true },
      });
      expect(graduate).toMatchObject({
        status: StudentStatus.GRADUATED,
        trackId: cloud,
        cohortId,
        user: { status: UserStatus.ACTIVE, passwordHash: '!no-password' },
      });
      expect(graduate.studentNumber).toMatch(/^ALM-[0-9A-F]{10}$/);
      await api()
        .post('/api/v1/students/import')
        .set(as(ada))
        .send({ cohortId, students: [] })
        .expect(403);
    });
  });

  describe('documents and the ID card', () => {
    it('keeps a student’s documents between them and admins', async () => {
      const file = { fileName: 'passport.pdf', contentType: 'application/pdf', base64Data: PDF };
      const uploaded = await api()
        .post(url(ada.id, '/documents'))
        .set(as(ada))
        .send(file)
        .expect(200);
      const [document] = uploaded.body.data.documents as {
        id: string;
        fileKey: string;
        url: string;
      }[];
      expect(document.fileKey).toContain(`students/${adaId}/`);
      expect(document.url).toContain('memory://files/students/');
      expect(storage.files.has(document.fileKey)).toBe(true);

      await api()
        .post(url(adaId, '/documents'))
        .set(as(admin))
        .send({ ...file, contentType: 'text/html' })
        .expect(400);
      await api().post(url(adaId, '/documents')).set(as(tutor)).send(file).expect(403);
      const teacher = await api().get(url(adaId)).set(as(tutor)).expect(200);
      expect(teacher.body.data.documents).toEqual([]);

      await api()
        .delete(url(adaId, `/documents/${document.id}`))
        .set(as(bola))
        .expect(404);
      await api()
        .delete(url(bolaId, `/documents/${document.id}`))
        .set(as(admin))
        .expect(404);
      const removed = await api()
        .delete(url(adaId, `/documents/${document.id}`))
        .set(as(admin))
        .expect(200);
      expect(removed.body.data.documents).toEqual([]);
      expect(storage.files.has(document.fileKey)).toBe(false);
    });

    it('reports on, and re-queues, the onboarding document checks', async () => {
      const none = await api()
        .get(url(adaId, '/documents/verification'))
        .set(as(admin))
        .expect(200);
      expect(none.body.data).toMatchObject({
        applicationId: null,
        summary: { total: 0, allSigned: true },
      });
      await api().post(url(adaId, '/documents/verify')).set(as(admin)).expect(404);

      const application = await ctx.prisma.application.create({
        data: {
          applicantEmail: 'Ada@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          documents: {
            create: [
              {
                fileKey: 'applications/x/onboarding/a.pdf',
                fileName: 'a.pdf',
                fileType: 'application/pdf',
                ocrStatus: 'failed',
                ocrError: 'unreadable',
                reviewStatus: 'pending',
              },
              { fileKey: 'applications/x/photo.png', fileName: 'photo.png', fileType: 'image/png' },
            ],
          },
        },
      });
      const report = await api()
        .get(url(adaId, '/documents/verification'))
        .set(as(admin))
        .expect(200);
      expect(report.body.data).toMatchObject({
        applicationId: application.id,
        summary: { total: 2, failed: 1, pending: 0, allSigned: false },
        reviewSummary: { pendingReview: 1, approved: 0, rejected: 0 },
      });
      const requeued = await api().post(url(adaId, '/documents/verify')).set(as(admin)).expect(200);
      expect(requeued.body.data.queued).toBe(1);
      const pdf = await ctx.prisma.applicationDocument.findFirstOrThrow({
        where: { fileName: 'a.pdf' },
      });
      expect(pdf).toMatchObject({ ocrStatus: 'pending', ocrError: null });
      await api().get(url(adaId, '/documents/verification')).set(as(tutor)).expect(403);
      await api().get(url(ada.id, '/documents/verification')).set(as(ada)).expect(403);
    });

    it('prints an ID card with the student’s details, safely', async () => {
      await ctx.prisma.profile.update({
        where: { userId: ada.id },
        data: { firstName: 'Ada<script>' },
      });
      const card = await api().post(url(ada.id, '/id-card')).set(as(ada)).send({}).expect(200);
      expect(card.body.data.studentNumber).toMatch(/^STU-/);
      expect(card.body.data.html).toContain('Ada&lt;script&gt;');
      expect(card.body.data.html).not.toContain('Ada<script>');
      expect(card.body.data.html).toContain('Cybersecurity');
      expect(card.body.data.html).toContain('Cohort 7');

      const withPhoto = await api()
        .post(url(adaId, '/id-card'))
        .set(as(admin))
        .send({ imageBase64: PNG })
        .expect(200);
      expect(withPhoto.body.data.html).toContain(`src="data:image/png;base64,${PNG}"`);
      const bad = await api()
        .post(url(adaId, '/id-card'))
        .set(as(admin))
        .send({ imageBase64: PDF })
        .expect(400);
      expect(bad.body.field).toBe('imageBase64');
      await api().post(url(adaId, '/id-card')).set(as(bola)).send({}).expect(404);
    });
  });

  describe('attendance and progress', () => {
    it('is recorded by the student’s teachers and read by the student', async () => {
      const attendance = {
        enrollmentId,
        sessionDate: '2027-03-02',
        status: 'PRESENT',
        notes: 'On time',
      };
      const created = await api()
        .post(url(adaId, '/attendance'))
        .set(as(tutor))
        .send(attendance)
        .expect(201);
      expect(created.body.data).toMatchObject({
        status: 'PRESENT',
        notes: 'On time',
        sessionDate: '2027-03-02T00:00:00.000Z',
        enrollment: { id: enrollmentId, course: { code: 'SEC101' } },
      });
      const twice = await api()
        .post(url(adaId, '/attendance'))
        .set(as(admin))
        .send(attendance)
        .expect(409);
      expect(twice.body.field).toBe('sessionDate');
      await api().post(url(bolaId, '/attendance')).set(as(admin)).send(attendance).expect(400);
      await api().post(url(bolaId, '/attendance')).set(as(tutor)).send(attendance).expect(404);
      await api().post(url(ada.id, '/attendance')).set(as(ada)).send(attendance).expect(403);

      const changed = await api()
        .patch(url(adaId, `/attendance/${created.body.data.id}`))
        .set(as(tutor))
        .send({ status: 'LATE', notes: null })
        .expect(200);
      expect(changed.body.data).toMatchObject({ status: 'LATE', notes: null });
      await api()
        .patch(url(bolaId, `/attendance/${created.body.data.id}`))
        .set(as(admin))
        .send({ status: 'ABSENT' })
        .expect(404);

      const mine = await api().get(url(ada.id, '/attendance?status=LATE')).set(as(ada)).expect(200);
      expect(mine.body.data).toHaveLength(1);
      expect(mine.body.pagination.total).toBe(1);
      await api().get(url(adaId, '/attendance')).set(as(bola)).expect(404);
    });

    it('tracks milestones with scores', async () => {
      const milestone = { enrollmentId, milestone: 'Module 1', status: 'COMPLETED', score: 82.5 };
      const created = await api()
        .post(url(adaId, '/progress'))
        .set(as(tutor))
        .send(milestone)
        .expect(201);
      expect(created.body.data).toMatchObject({
        milestone: 'Module 1',
        score: 82.5,
        metadata: null,
      });
      await api()
        .post(url(adaId, '/progress'))
        .set(as(tutor))
        .send({ ...milestone, score: 120 })
        .expect(400);
      await api().post(url(adaId, '/progress')).set(as(ada)).send(milestone).expect(403);

      const changed = await api()
        .patch(url(adaId, `/progress/${created.body.data.id}`))
        .set(as(admin))
        .send({ status: 'BLOCKED', score: null, metadata: { reason: 'resit' } })
        .expect(200);
      expect(changed.body.data).toMatchObject({
        status: 'BLOCKED',
        score: null,
        metadata: { reason: 'resit' },
      });
      await api()
        .patch(url(adaId, `/progress/${MISSING}`))
        .set(as(admin))
        .send({})
        .expect(404);

      const mine = await api().get(url(ada.id, '/progress')).set(as(ada)).expect(200);
      expect(mine.body.data).toHaveLength(1);
      const summary = await api().get(url(ada.id)).set(as(ada)).expect(200);
      expect(summary.body.data.progress).toMatchObject({
        enrollmentCount: 1,
        latestMilestone: 'Module 1',
        latestMilestoneStatus: 'BLOCKED',
      });
    });
  });
});
