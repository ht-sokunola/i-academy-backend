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
import { emailFaults } from './helpers/email-slots';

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

  let sessions = 0;
  /**
   * A meeting on the given day (an hour from 09:00 UTC) with these people invited and marked:
   * true present, false absent, null not marked yet.
   */
  const session = async (
    day: string,
    marks: [TestUser, boolean | null][],
    overrides: { status?: string; title?: string } = {},
  ) => {
    sessions += 1;
    const at = new Date(`${day}T09:00:00.000Z`);
    return ctx.prisma.meeting.create({
      data: {
        id: `0190c000-0000-7000-8000-${String(sessions).padStart(12, '0')}`,
        title: overrides.title ?? `Class on ${day}`,
        meetingType: 'scheduled',
        status: overrides.status ?? 'scheduled',
        startTime: at,
        endTime: new Date(at.getTime() + 3_600_000),
        timezone: 'Africa/Lagos',
        provider: 'zoom',
        providerMeetingId: `z-${sessions}`,
        joinUrl: 'https://zoom.example/j/1',
        cohortId,
        organizerId: tutor.id,
        organizerEmail: tutor.email,
        organizerName: 'Tutor',
        createdAt: at,
        updatedAt: at,
        participants: {
          create: [
            { email: tutor.email, userId: tutor.id, role: 'organizer', attended: true },
            ...marks.map(([user, attended]) => ({
              email: user.email,
              userId: user.id,
              role: 'attendee',
              attended,
              joinTime: attended ? at : null,
              leaveTime: attended ? new Date(at.getTime() + 3_000_000) : null,
            })),
          ],
        },
      },
    });
  };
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

    it('exports every matching student as flat rows, in the caller’s scope', async () => {
      const all = await api().get('/api/v1/students/export').set(as(admin)).expect(200);
      expect(all.body.data).toMatchObject({ total: 2, limit: 5000, truncated: false });
      expect(all.body.data.students).toHaveLength(2);
      expect(all.body.data.students.find((row: { id: string }) => row.id === adaId)).toEqual({
        id: adaId,
        studentNumber: expect.stringContaining('STU-'),
        firstName: 'Kemi',
        lastName: 'Adebayo',
        email: 'ada@example.com',
        phone: null,
        status: 'ENROLLED',
        cohort: 'Cohort 7',
        track: 'Cybersecurity',
        enrollmentDate: expect.any(String),
      });

      // The list's filters and search, without its paging.
      const filtered = await api()
        .get(`/api/v1/students/export?status=ONBOARDING&cohortId=${cohortId}`)
        .set(as(admin))
        .expect(200);
      expect(filtered.body.data.students.map((row: { id: string }) => row.id)).toEqual([bolaId]);
      const found = await api()
        .get('/api/v1/students/export?search=BOLA@')
        .set(as(admin))
        .expect(200);
      expect(found.body.data.total).toBe(1);
      await api().get('/api/v1/students/export?limit=10').set(as(admin)).expect(400);

      // A tutor gets the students on their tracks, even when asking for another track.
      const taught = await api().get('/api/v1/students/export').set(as(tutor)).expect(200);
      expect(taught.body.data.students.map((row: { id: string }) => row.id)).toEqual([adaId]);
      const other = await api()
        .get(`/api/v1/students/export?trackId=${cloud}`)
        .set(as(tutor))
        .expect(200);
      expect(other.body.data).toMatchObject({ students: [], total: 0 });

      await api().get('/api/v1/students/export').set(as(ada)).expect(403);
      await api().get('/api/v1/students/export').expect(401);
    });

    it('records each export in the audit log: who, the filters and how many rows, never the rows', async () => {
      await ctx.prisma.auditLog.deleteMany();
      await api().get('/api/v1/students').set(as(admin)).expect(200);
      await api()
        .get(`/api/v1/students/export?status=ONBOARDING&cohortId=${cohortId}&search=bola`)
        .set(as(admin))
        .expect(200);
      await api().get('/api/v1/students/export').set(as(tutor)).expect(200);
      // Refused exports hand nothing out, so they leave no row.
      await api().get('/api/v1/students/export').set(as(ada)).expect(403);
      await api().get('/api/v1/students/export?limit=10').set(as(admin)).expect(400);
      // The row is written after the response has gone out.
      await new Promise((resolve) => setTimeout(resolve, 300));

      const rows = await ctx.prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
      // Only the exports: listing students is an ordinary read.
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        userId: admin.id,
        userEmail: admin.email,
        userRole: 'ADMIN',
        method: 'GET',
        statusCode: 200,
        path: `/api/v1/students/export?rows=1&total=1&truncated=false&cohortId=${cohortId}&status=ONBOARDING&search=bola`,
      });
      expect(rows[1]).toMatchObject({
        userId: tutor.id,
        userRole: 'TUTOR',
        path: '/api/v1/students/export?rows=1&total=1&truncated=false',
      });
      expect(JSON.stringify(rows)).not.toContain('bola@example.com');
      expect(JSON.stringify(rows)).not.toContain('Adebayo');
    });

    it('stops an export at the limit and says there were more', async () => {
      const extra = Array.from({ length: 5000 }, (_, index) => ({
        id: `0190b000-0000-7000-8000-${String(index).padStart(12, '0')}`,
        email: `bulk-${index}@example.com`,
      }));
      await ctx.prisma.user.createMany({
        data: extra.map((user) => ({ ...user, passwordHash: '!none', role: Role.STUDENT })),
      });
      await ctx.prisma.student.createMany({
        data: extra.map((user, index) => ({
          userId: user.id,
          studentNumber: `BULK-${index}`,
          enrollmentDate: new Date('2027-01-01'),
          cohortId,
          trackId: cloud,
        })),
      });

      await ctx.prisma.auditLog.deleteMany();
      const capped = await api().get('/api/v1/students/export').set(as(admin)).expect(200);
      expect(capped.body.data).toMatchObject({ total: 5002, limit: 5000, truncated: true });
      expect(capped.body.data.students).toHaveLength(5000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await ctx.prisma.auditLog.findMany({ select: { path: true } })).toEqual([
        { path: '/api/v1/students/export?rows=5000&total=5002&truncated=true' },
      ]);
      // Narrowing the filters brings the rest within reach.
      const narrowed = await api()
        .get(`/api/v1/students/export?trackId=${cyber}`)
        .set(as(admin))
        .expect(200);
      expect(narrowed.body.data).toMatchObject({ total: 1, truncated: false });
    });

    it('gives the averages for the listed students, and none when nothing is recorded', async () => {
      const empty = await api().get('/api/v1/students').set(as(admin)).expect(200);
      expect(empty.body.averages).toEqual({
        attendanceRate: null,
        attendanceRecords: 0,
        averageScore: null,
        scoreRecords: 0,
      });

      // Attendance comes from meetings: Ada was at two of the three she was marked for.
      await session('2027-01-12', [[ada, true]]);
      await session('2027-01-13', [[ada, true]]);
      await session('2027-01-14', [[ada, false]]);
      // None of these count: not marked yet, cancelled, not over yet, and the organiser's own
      // place in every one of them.
      await session('2027-01-15', [[ada, null]]);
      await session('2027-01-16', [[ada, false]], { status: 'cancelled' });
      await session('2027-01-25', [[ada, false]]);
      // The old course register is not read any more.
      await ctx.prisma.attendanceRecord.create({
        data: { enrollmentId, sessionDate: new Date('2027-01-12'), status: 'ABSENT' },
      });
      await ctx.prisma.progressSnapshot.createMany({
        data: [
          { enrollmentId, milestone: 'Week 1', status: 'COMPLETED', score: 80 },
          { enrollmentId, milestone: 'Week 2', status: 'COMPLETED', score: 65 },
          { enrollmentId, milestone: 'Week 3', status: 'IN_PROGRESS' },
        ],
      });
      const all = await api().get('/api/v1/students').set(as(admin)).expect(200);
      expect(all.body.averages).toEqual({
        attendanceRate: 66.7,
        attendanceRecords: 3,
        averageScore: 72.5,
        scoreRecords: 2,
      });
      // The cohort and track filter narrows them; the status filter and the search do not.
      const cloudOnly = await api()
        .get(`/api/v1/students?trackId=${cloud}`)
        .set(as(admin))
        .expect(200);
      expect(cloudOnly.body.averages).toMatchObject({ attendanceRate: null, scoreRecords: 0 });
      const taught = await api().get('/api/v1/students').set(as(tutor)).expect(200);
      expect(taught.body.averages).toMatchObject({ attendanceRate: 66.7, averageScore: 72.5 });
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
        // Not made from an application.
        applicationId: null,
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
      // Added as enrolled, so welcomed: with their number, and only the placement they have.
      const welcome = await ctx.prisma.emailOutbox.findFirstOrThrow({
        where: { templateKey: 'onboarding-complete', toEmail: user.email },
      });
      const payload = ctx.outbox.openPayload(welcome.payloadEnc!);
      expect(payload.html?.EnrolmentDetails.split('\n')).toEqual([
        '<li>Student number: HTA/2027/000050</li>',
        '<li>Track: Cybersecurity</li>',
        '<li>Cohort: Cohort 7</li>',
        '<li>Start date: 1 March 2027</li>',
        '<li>End date: 1 September 2027</li>',
        '<li>Duration: 6 months</li>',
      ]);
      // This account already has a password, so it is told to sign in.
      expect(new URL(payload.data.ActionUrl).pathname).toBe('/');
      expect(emailFaults('onboarding-complete', payload)).toEqual([]);

      // Someone who is applying is admitted through their application, not added around it.
      const applying = await insertUser(ctx, Role.STUDENT, { withoutStudentRecord: true });
      await ctx.prisma.application.create({
        data: { applicantEmail: applying.email, firstName: 'Ada', lastName: 'Obi', cohortId },
      });
      const around = await api()
        .post('/api/v1/students')
        .set(as(admin))
        .send({ ...body, userId: applying.id, studentNumber: 'HTA/2027/000051' })
        .expect(409);
      expect(around.body.code).toBe('DOCUMENTS_NOT_APPROVED');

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
      // Enrolling is what lets a waiting applicant in, and what welcomes them: once.
      const account = await ctx.prisma.user.findUniqueOrThrow({ where: { id: bola.id } });
      expect(account.status).toBe(UserStatus.ACTIVE);
      const welcomes = () =>
        ctx.prisma.emailOutbox.count({
          where: { templateKey: 'onboarding-complete', toEmail: bola.email },
        });
      expect(await welcomes()).toBe(1);
      await api().patch(url(bolaId)).set(as(admin)).send({ status: 'ENROLLED' }).expect(200);
      await api()
        .patch(url(bolaId))
        .set(as(admin))
        .send({ extras: { shirt: 'L' } })
        .expect(200);
      expect(await welcomes()).toBe(1);
      // A student on no cohort or track is told their number and nothing invented.
      const loose = await insertUser(ctx, Role.STUDENT, { email: 'loose@example.com' });
      const looseId = (await ctx.prisma.student.findUniqueOrThrow({ where: { userId: loose.id } }))
        .id;
      await ctx.prisma.student.update({
        where: { id: looseId },
        data: { status: StudentStatus.ONBOARDING_ACCEPTED, studentNumber: 'HTA/2027/000077' },
      });
      await api().patch(url(looseId)).set(as(admin)).send({ status: 'ENROLLED' }).expect(200);
      const bare = await ctx.prisma.emailOutbox.findFirstOrThrow({
        where: { templateKey: 'onboarding-complete', toEmail: 'loose@example.com' },
      });
      const barePayload = ctx.outbox.openPayload(bare.payloadEnc!);
      expect(barePayload.html?.EnrolmentDetails).toBe('<li>Student number: HTA/2027/000077</li>');
      expect(emailFaults('onboarding-complete', barePayload)).toEqual([]);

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

    it('returns the onboarding documents with the student record, review and automatic check apart', async () => {
      const application = await ctx.prisma.application.create({
        data: {
          applicantEmail: 'someone-else@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          // The link on the student record decides, not the email address.
          student: { connect: { id: adaId } },
          documents: {
            create: [
              {
                fileKey: 'applications/x/onboarding/passport.pdf',
                fileName: 'ada-obi_passport_2027.pdf',
                fileType: 'application/pdf',
                uploadedAt: new Date('2027-01-10T09:00:00Z'),
                ocrStatus: 'pending',
                ocrMetadata: { expectedType: 'passport' },
                reviewStatus: 'approved',
                reviewedAt: new Date('2027-01-12T09:00:00Z'),
              },
              {
                fileKey: 'applications/x/onboarding/conduct.pdf',
                fileName: 'ada-obi_code-of-conduct_2027.pdf',
                fileType: 'application/pdf',
                uploadedAt: new Date('2027-01-11T09:00:00Z'),
                ocrStatus: 'completed',
                signatureDetected: true,
                classifiedType: 'code_of_conduct',
                reviewStatus: 'rejected',
                reviewedAt: new Date('2027-01-12T10:00:00Z'),
                rejectionReason: 'Not signed on every page',
              },
              // Attached by an admin: not an onboarding document, so not on the student record.
              { fileKey: 'applications/x/note.png', fileName: 'note.png', fileType: 'image/png' },
            ],
          },
        },
      });

      for (const [caller, id] of [
        [admin, adaId],
        [ada, ada.id],
      ] as const) {
        const detail = await api().get(url(id)).set(as(caller)).expect(200);
        expect(detail.body.data.documents).toEqual([]);
        expect(detail.body.data.onboardingDocuments).toEqual([
          {
            id: expect.any(String),
            fileName: 'ada-obi_code-of-conduct_2027.pdf',
            fileType: 'application/pdf',
            documentType: null,
            uploadedAt: '2027-01-11T09:00:00.000Z',
            url: expect.stringContaining('applications/x/onboarding/conduct.pdf'),
            reviewStatus: 'rejected',
            reviewedAt: '2027-01-12T10:00:00.000Z',
            rejectionReason: 'Not signed on every page',
            automaticCheckStatus: 'completed',
          },
          expect.objectContaining({
            fileName: 'ada-obi_passport_2027.pdf',
            documentType: 'passport',
            reviewStatus: 'approved',
            rejectionReason: null,
            automaticCheckStatus: 'pending',
          }),
        ]);
      }
      // A teacher sees the student, not their documents; another student sees nothing at all.
      const taught = await api().get(url(adaId)).set(as(tutor)).expect(200);
      expect(taught.body.data).toMatchObject({ documents: [], onboardingDocuments: [] });
      await api().get(url(adaId)).set(as(bola)).expect(404);
      const none = await api().get(url(bolaId)).set(as(admin)).expect(200);
      expect(none.body.data.onboardingDocuments).toEqual([]);

      // The onboarding detail: an approved document is approved whatever the automatic check says.
      const report = await api()
        .get(url(adaId, '/documents/verification'))
        .set(as(admin))
        .expect(200);
      expect(report.body.data).toMatchObject({
        applicationId: application.id,
        reviewSummary: { total: 2, pendingReview: 0, approved: 1, rejected: 1 },
        automaticCheckSummary: { total: 3, completed: 1, pending: 1, failed: 0 },
        summary: { total: 3, completed: 1, pending: 1 },
      });
      const [conduct, passport, note] = report.body.data.documents as Record<string, unknown>[];
      expect(passport).toMatchObject({
        documentType: 'passport',
        review: {
          status: 'approved',
          reviewedAt: '2027-01-12T09:00:00.000Z',
          rejectionReason: null,
        },
        automaticCheck: { status: 'pending', signatureDetected: null, typeMismatch: false },
      });
      expect(conduct).toMatchObject({
        review: { status: 'rejected', rejectionReason: 'Not signed on every page' },
        automaticCheck: {
          status: 'completed',
          detectedType: 'code_of_conduct',
          signatureDetected: true,
        },
        // The older flat names still answer.
        reviewStatus: 'rejected',
        ocrStatus: 'completed',
      });
      expect(note).toMatchObject({ review: null, automaticCheck: null });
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
    it('reads a student’s attendance from the meetings they were marked at', async () => {
      const first = await session('2027-01-12', [
        [ada, true],
        [bola, false],
      ]);
      const second = await session('2027-01-13', [[ada, false]]);
      await session('2027-01-14', [[ada, null]]);
      await session('2027-01-15', [[ada, true]], { status: 'cancelled' });
      await session('2027-01-25', [[ada, true]]);

      const mine = await api().get(url(ada.id, '/attendance')).set(as(ada)).expect(200);
      // Newest first; the unmarked, cancelled and future meetings are not on the register.
      expect(mine.body.data).toEqual([
        {
          id: second.id,
          meetingId: second.id,
          title: 'Class on 2027-01-13',
          sessionDate: '2027-01-13T09:00:00.000Z',
          endTime: '2027-01-13T10:00:00.000Z',
          timezone: 'Africa/Lagos',
          status: 'ABSENT',
          joinTime: null,
          leaveTime: null,
        },
        {
          id: first.id,
          meetingId: first.id,
          title: 'Class on 2027-01-12',
          sessionDate: '2027-01-12T09:00:00.000Z',
          endTime: '2027-01-12T10:00:00.000Z',
          timezone: 'Africa/Lagos',
          status: 'PRESENT',
          joinTime: '2027-01-12T09:00:00.000Z',
          leaveTime: '2027-01-12T09:50:00.000Z',
        },
      ]);
      expect(mine.body.pagination).toMatchObject({ total: 2 });

      const count = async (status: string) =>
        (
          await api()
            .get(url(ada.id, `/attendance?status=${status}&limit=1`))
            .set(as(ada))
        ).body.pagination.total as number;
      expect(await count('PRESENT')).toBe(1);
      expect(await count('ABSENT')).toBe(1);
      // Meetings mark present or absent, nothing else.
      expect(await count('LATE')).toBe(0);
      expect(await count('EXCUSED')).toBe(0);
      await api().get(url(ada.id, '/attendance?status=nope')).set(as(ada)).expect(400);

      // Who may read it is unchanged: the student, their teachers and admins.
      const forTutor = await api().get(url(adaId, '/attendance')).set(as(tutor)).expect(200);
      expect(forTutor.body.pagination.total).toBe(2);
      const forAdmin = await api().get(url(bolaId, '/attendance')).set(as(admin)).expect(200);
      expect(forAdmin.body.data.map((row: { status: string }) => row.status)).toEqual(['ABSENT']);
      await api().get(url(adaId, '/attendance')).set(as(bola)).expect(404);
      await api().get(url(bolaId, '/attendance')).set(as(tutor)).expect(404);
    });

    it('no longer takes entries for the old course register', async () => {
      // Attendance is marked on the meeting. The two routes that wrote the old register are gone.
      await api()
        .post(url(adaId, '/attendance'))
        .set(as(admin))
        .send({ enrollmentId, sessionDate: '2027-03-02', status: 'PRESENT' })
        .expect(404);
      await api()
        .patch(url(adaId, `/attendance/${enrollmentId}`))
        .set(as(admin))
        .send({ status: 'ABSENT' })
        .expect(404);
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
