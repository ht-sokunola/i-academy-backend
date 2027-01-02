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
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import {
  auth,
  createTestApp,
  createUser,
  insertUser,
  lastEmailTo,
  login,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';
import { emailFaults } from './helpers/email-slots';

const NOW = '2027-01-20T12:00:00+01:00';
const NOW_ISO = new Date(NOW).toISOString();
const MISSING = '0190a000-0000-7000-8000-000000000000';
const PDF = Buffer.from('%PDF-1.4 a small document').toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');

describe('Applications', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let admin: TestUser;
  let trackId: string;
  let otherTrackId: string;
  let formId: string;
  let cohortId: string;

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
    trackId = (await track('Cybersecurity')).id;
    otherTrackId = (await track('Cloud')).id;
    formId = (await ctx.prisma.applicationForm.create({ data: { name: 'Apply', fields: [] } })).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          acceptingApplications: true,
          applicationStartAt: new Date('2027-01-01'),
          applicationEndAt: new Date('2027-02-01'),
          applicationFormId: formId,
          tracks: { create: { trackId } },
        },
      })
    ).id;
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const url = (id: string, rest = '') => `/api/v1/applications/${id}${rest}`;
  const owner = (email: string) => ({ 'X-Applicant-Email': email });

  const answers = (email: string, extra: object[] = []) => [
    { fieldId: 'f1', fieldType: 'text', fieldLabel: 'First name', answer: 'Ada' },
    { fieldId: 'f2', fieldType: 'text', fieldLabel: 'Surname', answer: 'Obi' },
    { fieldId: 'f3', fieldType: 'tel', fieldLabel: 'Phone', answer: '08030000000' },
    { fieldId: 'f4', fieldType: 'email', fieldLabel: 'Email', answer: email },
    ...extra,
  ];
  const body = (email: string, overrides: Record<string, unknown> = {}) => ({
    applicationFormId: formId,
    cohortId,
    trackId,
    responses: answers(email),
    ...overrides,
  });

  /** The first step of applying: an account and a one-time link. Returns the link's token. */
  async function link(email: string): Promise<string> {
    const res = await api().post('/api/v1/auth/register-applicant').send({ email }).expect(200);
    return res.body.data.nonceToken as string;
  }

  /** Applies through the emailed link and returns the application. */
  async function apply(email = 'ada@example.com', overrides: Record<string, unknown> = {}) {
    const nonceToken = await link(email);
    const res = await api()
      .post('/api/v1/applications')
      .send(body(email, { nonceToken, ...overrides }))
      .expect(201);
    return res.body.data as { id: string; status: string; metadata: Record<string, unknown> };
  }

  const setStatus = (id: string, status: string) =>
    api().patch(url(id, '/status')).set(as(admin)).send({ status });

  /** Walks an application to an admission offer the short way. */
  async function offered(email = 'ada@example.com') {
    const application = await apply(email);
    await setStatus(application.id, 'REVIEWING').expect(200);
    await setStatus(application.id, 'ADMISSION_OFFERED').expect(200);
    return application;
  }

  /** An applicant who has accepted their offer. */
  async function accepted(email = 'ada@example.com') {
    const application = await offered(email);
    await api().post(url(application.id, '/accept-admission')).set(owner(email)).expect(200);
    return application;
  }

  const upload = (id: string, email: string, overrides: Record<string, unknown> = {}) =>
    api()
      .post(url(id, '/onboarding/documents'))
      .send({
        applicantEmail: email,
        fileName: 'passport.pdf',
        contentType: 'application/pdf',
        base64Data: PDF,
        metadata: { type: 'passport' },
        ...overrides,
      });

  const REQUIRED = ['letter_of_recommendation', 'code_of_conduct', 'photo_media_consent'];
  /** An admin sends in the required documents for the student, then approves what is waiting. */
  async function helpWithDocuments(id: string) {
    for (const type of REQUIRED) {
      await api()
        .post(url(id, '/onboarding/documents'))
        .set(as(admin))
        .send({ fileName: `${type}.pdf`, base64Data: PDF, metadata: { type } })
        .expect(200);
    }
    const waiting = await ctx.prisma.applicationDocument.findMany({
      where: { applicationId: id, reviewStatus: 'pending' },
    });
    await api()
      .patch(url(id, '/documents/bulk-review'))
      .set(as(admin))
      .send({ documentIds: waiting.map((doc) => doc.id), status: 'approved' })
      .expect(200);
  }

  const contacts = [
    {
      name: 'Chidi Obi',
      relationship: 'Brother',
      phone: '08031111111',
      email: 'chidi@example.com',
      address: '1 Marina, Lagos',
    },
    {
      name: 'Ngozi Obi',
      relationship: 'Mother',
      phone: '08032222222',
      email: 'ngozi@example.com',
      address: '2 Marina, Lagos',
    },
  ];

  /** An open entry test for the cohort's track, made the way an admin would. */
  async function entryTest(): Promise<{ assessmentId: string; distributionId: string }> {
    const generate = await api()
      .post('/api/v1/assessments/generate')
      .set(as(admin))
      .send({
        course_type: 'cybersecurity',
        difficulty: 'beginner',
        question_type: 'multiple_choice',
        knowledge_questions: 2,
        aptitude_questions: 2,
        track_id: trackId,
        candidate_level: 'beginner',
        variant: 'application',
      })
      .expect(202);
    const taskId = generate.body.data.task_id as string;
    await ctx.app.get(AssessmentGenerationService).run(taskId, true);
    const task = await api().get(`/api/v1/assessments/task/${taskId}`).expect(200);
    const assessmentId = task.body.data.result.assessment_id as string;
    const created = await api()
      .post('/api/v1/assessments/distributions')
      .set(as(admin))
      .send({
        assessment_id: assessmentId,
        title: 'Cybersecurity Application Assessment - Cohort 7',
        description: 'Entry test',
        target_type: 'GROUP',
        cohort_id: cohortId,
        track_id: trackId,
        available_from: '2027-01-19T08:00:00Z',
        available_until: '2027-01-30T08:00:00Z',
        max_attempts: 1,
        passing_score: 50,
        time_limit_minutes: 90,
        is_proctored: true,
      })
      .expect(201);
    const distributionId = created.body.data.distribution_id as string;
    await api()
      .post(`/api/v1/assessments/distributions/${distributionId}/publish`)
      .set(as(admin))
      .expect(200);
    return { assessmentId, distributionId };
  }

  describe('applying', () => {
    it('needs the emailed link, and files the application for the link’s owner', async () => {
      await api().post('/api/v1/applications').send(body('ada@example.com')).expect(401);

      const nonceToken = await link('ada@example.com');
      const res = await api()
        .post('/api/v1/applications')
        .send(
          body('someone-else@example.com', {
            nonceToken,
            // Neither of these is the caller's to decide.
            applicantEmail: 'victim@example.com',
            metadata: { userId: MISSING, source: 'newsletter' },
          }),
        )
        .expect(201);
      const account = await ctx.prisma.user.findFirstOrThrow({
        where: { email: 'ada@example.com' },
        include: { profile: true },
      });
      expect(res.body.data).toMatchObject({
        applicantEmail: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Obi',
        phone: '08030000000',
        status: 'PENDING',
        metadata: { userId: account.id, source: 'newsletter' },
        cohort: { id: cohortId, name: 'Cohort 7' },
        track: { id: trackId, name: 'Cybersecurity' },
        notes: [],
        documents: [],
      });
      expect(account.profile).toMatchObject({ firstName: 'Ada', lastName: 'Obi' });
      expect(await ctx.prisma.user.count({ where: { email: 'victim@example.com' } })).toBe(0);

      const email = await lastEmailTo(ctx, 'ada@example.com');
      expect(email).toMatchObject({ templateKey: 'successful-application' });
      expect(email?.payload.data).toMatchObject({
        Name: 'Ada',
        ApplicationNumber: res.body.data.id,
        ApplicationDate: '20 January 2027',
        ApplicationTrackingUrl: expect.stringContaining(
          `/application/tracking/${res.body.data.id}`,
        ),
      });

      // The link is spent.
      const again = await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken }))
        .expect(400);
      expect(again.body.code).toBe('LINK_INVALID');
      expect(await ctx.prisma.application.count()).toBe(1);
    });

    it('refuses a link for another form, a track the cohort lacks and a closed cohort', async () => {
      const otherForm = await ctx.prisma.applicationForm.create({
        data: { name: 'Other', fields: [] },
      });
      const nonceToken = await link('ada@example.com');
      const wrongForm = await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken, applicationFormId: otherForm.id }))
        .expect(400);
      expect(wrongForm.body.code).toBe('LINK_INVALID');

      const wrongTrack = await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken, trackId: otherTrackId }))
        .expect(400);
      expect(wrongTrack.body).toMatchObject({ code: 'VALIDATION_FAILED', field: 'trackId' });
      // A refused application does not spend the link.
      const accepting = (acceptingApplications: boolean) =>
        ctx.prisma.cohort.update({ where: { id: cohortId }, data: { acceptingApplications } });
      await accepting(false);
      const late = await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken }))
        .expect(400);
      expect(late.body.code).toBe('APPLICATIONS_CLOSED');
      await accepting(true);
      await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken }))
        .expect(201);
    });

    it('lets an admin apply for someone, once, without touching a staff profile', async () => {
      const res = await api()
        .post('/api/v1/applications')
        .set(as(admin))
        .send(body('bola@example.com'))
        .expect(201);
      const account = await ctx.prisma.user.findFirstOrThrow({
        where: { email: 'bola@example.com' },
      });
      expect(account).toMatchObject({ role: Role.STUDENT, status: UserStatus.PENDING });
      expect(res.body.data.metadata).toEqual({ userId: account.id });

      const twice = await api()
        .post('/api/v1/applications')
        .set(as(admin))
        .send(body('BOLA@example.com'))
        .expect(409);
      expect(twice.body.code).toBe('ALREADY_APPLIED');

      const tutor = await insertUser(ctx, Role.TUTOR, { firstName: 'Tunde' });
      await api().post('/api/v1/applications').set(as(admin)).send(body(tutor.email)).expect(201);
      const profile = await ctx.prisma.profile.findUniqueOrThrow({ where: { userId: tutor.id } });
      expect(profile.firstName).toBe('Tunde');

      await api()
        .post('/api/v1/applications')
        .set(as(admin))
        .send(body('x', { responses: [] }))
        .expect(400);
    });

    it('takes form files only through the link and only signs files uploaded that way', async () => {
      const file = { fileName: 'cv.pdf', contentType: 'application/pdf', base64Data: PDF };
      await api().post('/api/v1/applications/upload-file').send(file).expect(401);
      const nonceToken = await link('ada@example.com');
      await api()
        .post('/api/v1/applications/upload-file')
        .send({ ...file, nonceToken, contentType: 'image/png' })
        .expect(400);
      const uploaded = await api()
        .post('/api/v1/applications/upload-file')
        .send({ ...file, nonceToken })
        .expect(200);
      const key = uploaded.body.data.key as string;
      expect(key).toMatch(/^applications\/form-uploads\/[0-9a-f-]+\.pdf$/);
      expect(storage.files.has(key)).toBe(true);

      const fileAnswer = (answer: string) =>
        answers('ada@example.com', [
          { fieldId: 'f5', fieldType: 'file', fieldLabel: 'CV', answer },
        ]);
      const stolen = await api()
        .post('/api/v1/applications')
        .send(
          body('ada@example.com', {
            nonceToken,
            responses: fileAnswer(`applications/${MISSING}/onboarding/passport.pdf`),
          }),
        )
        .expect(400);
      expect(stolen.body.field).toBe('responses');

      const res = await api()
        .post('/api/v1/applications')
        .send(body('ada@example.com', { nonceToken, responses: fileAnswer(key) }))
        .expect(201);
      const cv = (res.body.data.responses as { fieldId: string; answer: string }[]).find(
        (item) => item.fieldId === 'f5',
      );
      expect(cv?.answer).toBe(`memory://files/${key}?expiresIn=900`);
      const stored = await ctx.prisma.application.findUniqueOrThrow({
        where: { id: res.body.data.id },
      });
      expect(JSON.stringify(stored.responses)).toContain(`"answer":"${key}"`);
    });
  });

  it('lets one application link store thirty files, and no more', async () => {
    const nonceToken = await link('ada@example.com');
    const file = {
      fileName: 'cv.pdf',
      contentType: 'application/pdf',
      base64Data: PDF,
      nonceToken,
    };
    const send = () => api().post('/api/v1/applications/upload-file').send(file);
    // Twenty a minute is the route's own limit, so the counter is moved on rather than filled.
    await send().expect(200);
    const [key] = await ctx.redis.keys('rl:form-files:*');
    expect(await ctx.redis.ttl(key)).toBeGreaterThan(23 * 3600);
    await ctx.redis.set(key, '29', 'KEEPTTL');
    // A file that is refused does not count.
    await api()
      .post('/api/v1/applications/upload-file')
      .send({ ...file, contentType: 'image/png' })
      .expect(400);
    await send().expect(200);
    const full = await send().expect(429);
    expect(full.body.code).toBe('RATE_LIMITED');
    expect(storage.files.size).toBe(2);
  });

  describe('reading', () => {
    it('shows the status to anyone, the application to its owner and everything to admins', async () => {
      const application = await apply();
      await api()
        .post(url(application.id, '/notes'))
        .set(as(admin))
        .send({ note: 'Strong answers' })
        .expect(200);

      const anonymous = await api().get(url(application.id)).expect(200);
      expect(Object.keys(anonymous.body.data).sort()).toEqual(
        ['cohort', 'id', 'status', 'submittedAt', 'track'].sort(),
      );
      const guess = await api().get(url(application.id)).set(owner('eve@example.com')).expect(200);
      expect(guess.body.data.applicantEmail).toBeUndefined();

      const own = await api().get(url(application.id)).set(owner('Ada@Example.com')).expect(200);
      expect(own.body.data).toMatchObject({
        applicantEmail: 'ada@example.com',
        firstName: 'Ada',
        notes: [],
        reviewer: null,
      });

      const full = await api().get(url(application.id)).set(as(admin)).expect(200);
      expect(full.body.data.notes).toEqual([
        expect.objectContaining({ note: 'Strong answers', authorId: admin.id }),
      ]);
      await api().get(url(MISSING)).expect(404);
      await api().get(url('nope')).expect(400);
    });

    it('lists for admins only, with filters and search', async () => {
      const ada = await apply('ada@example.com');
      await apply('bola@example.com', {
        responses: [{ fieldId: 'f1', fieldType: 'text', fieldLabel: 'First name', answer: 'Bola' }],
      });
      await setStatus(ada.id, 'REVIEWING').expect(200);

      await api().get('/api/v1/applications').expect(401);
      const tutor = await createUser(ctx, Role.TUTOR);
      await api().get('/api/v1/applications').set(as(tutor)).expect(403);
      const student = await createUser(ctx, Role.STUDENT);
      await api().get('/api/v1/applications').set(as(student)).expect(403);

      const all = await api().get('/api/v1/applications?limit=1').set(as(admin)).expect(200);
      expect(all.body.pagination).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
      const reviewing = await api()
        .get(`/api/v1/applications?status=REVIEWING&cohortId=${cohortId}&trackId=${trackId}`)
        .set(as(admin))
        .expect(200);
      expect(reviewing.body.data.map((row: { id: string }) => row.id)).toEqual([ada.id]);
      // The counts cover the cohort and track, whatever the status filter, page or search.
      expect(reviewing.body.stats).toEqual({ PENDING: 1, REVIEWING: 1 });
      const found = await api().get('/api/v1/applications?search=BOLA').set(as(admin)).expect(200);
      expect(found.body.data).toHaveLength(1);
      expect(found.body.data[0].applicantEmail).toBe('bola@example.com');
      await api().get('/api/v1/applications?search=b').set(as(admin)).expect(400);
    });

    it('exports every application matching the list’s filters, for admins, and records it', async () => {
      const ada = await apply('ada@example.com');
      const bola = await apply('bola@example.com');
      await setStatus(ada.id, 'REVIEWING').expect(200);
      await ctx.prisma.auditLog.deleteMany();
      const get = (query = '') => api().get(`/api/v1/applications/export${query}`);

      const all = await get().set(as(admin)).expect(200);
      expect(all.body.data).toMatchObject({ total: 2, limit: 5000, truncated: false });
      expect(all.body.data.applications).toHaveLength(2);
      const row = all.body.data.applications.find((item: { id: string }) => item.id === ada.id);
      // Flat, and only what a spreadsheet needs: no answers, documents or notes.
      expect(row).toEqual({
        id: ada.id,
        firstName: expect.any(String),
        lastName: expect.any(String),
        email: 'ada@example.com',
        phone: row.phone as string | null,
        status: 'REVIEWING',
        cohort: 'Cohort 7',
        track: 'Cybersecurity',
        applicationForm: 'Apply',
        submittedAt: expect.any(String),
        reviewedAt: row.reviewedAt as string | null,
      });

      // The list's filters and search, without its paging.
      const ids = (res: { body: { data: { applications: { id: string }[] } } }) =>
        res.body.data.applications.map((item) => item.id);
      const filtered = await get(
        `?status=PENDING&cohortId=${cohortId}&trackId=${trackId}&applicationFormId=${formId}`,
      )
        .set(as(admin))
        .expect(200);
      expect(ids(filtered)).toEqual([bola.id]);
      const list = await api()
        .get(`/api/v1/applications?status=PENDING&cohortId=${cohortId}`)
        .set(as(admin))
        .expect(200);
      expect(ids(filtered)).toEqual(list.body.data.map((item: { id: string }) => item.id));
      expect(ids(await get('?search=BOLA').set(as(admin)).expect(200))).toEqual([bola.id]);
      expect((await get(`?trackId=${otherTrackId}`).set(as(admin)).expect(200)).body.data).toEqual({
        applications: [],
        total: 0,
        limit: 5000,
        truncated: false,
      });
      await get('?limit=10').set(as(admin)).expect(400);
      await get('?search=b').set(as(admin)).expect(400);

      // Admins only; a refused export hands nothing out and leaves no row.
      const tutor = await createUser(ctx, Role.TUTOR);
      await get().set(as(tutor)).expect(403);
      await get().expect(401);
      await new Promise((resolve) => setTimeout(resolve, 300));

      const logged = await ctx.prisma.auditLog.findMany({
        where: { path: { contains: '/applications/export' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(logged.map((entry) => entry.path)).toEqual([
        '/api/v1/applications/export?rows=2&total=2&truncated=false',
        `/api/v1/applications/export?rows=1&total=1&truncated=false&cohortId=${cohortId}&trackId=${trackId}&applicationFormId=${formId}&status=PENDING`,
        '/api/v1/applications/export?rows=1&total=1&truncated=false&search=BOLA',
        `/api/v1/applications/export?rows=0&total=0&truncated=false&trackId=${otherTrackId}`,
      ]);
      expect(logged[0]).toMatchObject({
        userId: admin.id,
        userRole: 'ADMIN',
        method: 'GET',
        statusCode: 200,
      });
      expect(JSON.stringify(logged)).not.toContain('ada@example.com');
    });

    it('stops an export at the limit and says there were more', async () => {
      await ctx.prisma.application.createMany({
        data: Array.from({ length: 5001 }, (_, index) => ({
          applicantEmail: `bulk-${index}@example.com`,
          firstName: 'Bulk',
          lastName: `No${index}`,
          cohortId,
          trackId,
          applicationFormId: formId,
          submittedAt: new Date(Date.parse('2027-01-01T00:00:00Z') + index * 1000),
        })),
      });
      const res = await api().get('/api/v1/applications/export').set(as(admin)).expect(200);
      expect(res.body.data).toMatchObject({ total: 5001, limit: 5000, truncated: true });
      expect(res.body.data.applications).toHaveLength(5000);
      // Newest first, so the one left out is the oldest.
      expect(res.body.data.applications[0].email).toBe('bulk-5000@example.com');
      expect(res.body.data.applications.at(-1).email).toBe('bulk-1@example.com');
    });
  });

  describe('moving through the stages', () => {
    it('follows the allowed order, emails the applicant and lets an approved one sign in', async () => {
      const application = await apply();
      const skip = await setStatus(application.id, 'ADMISSION_OFFERED').expect(409);
      expect(skip.body).toMatchObject({ code: 'INVALID_STATUS_CHANGE', field: 'status' });
      expect(skip.body.message).toMatch(
        /^An application that is [a-z ]+ can only become [a-z ]+\.$/,
      );

      const reviewing = await setStatus(application.id, 'REVIEWING').expect(200);
      expect(reviewing.body.data).toMatchObject({
        status: 'REVIEWING',
        reviewer: { id: admin.id },
        reviewedAt: new Date(NOW).toISOString(),
      });

      await setStatus(application.id, 'APPROVED').expect(200);
      const account = await ctx.prisma.user.findFirstOrThrow({
        where: { email: 'ada@example.com' },
      });
      expect(account.status).toBe(UserStatus.ACTIVE);

      await setStatus(application.id, 'ADMISSION_OFFERED').expect(200);
      const offer = await lastEmailTo(ctx, 'ada@example.com');
      expect(offer).toMatchObject({ templateKey: 'accepted-application' });
      expect(offer?.payload.data).toMatchObject({
        Name: 'Ada',
        OfferSummary: 'an offer to join Cohort 7 of our Cybersecurity Training Programme',
        SelectionNote:
          'You should be very proud of your achievement of being amongst the 1 participant selected for this cohort out of 1 applicant.',
        PortalUrl: expect.stringMatching(new RegExp(`/application/portal/${application.id}$`)),
      });
      expect(emailFaults('accepted-application', offer!.payload)).toEqual([]);

      const other = await apply('bola@example.com');
      await setStatus(other.id, 'REJECTED').expect(200);
      expect(await lastEmailTo(ctx, 'bola@example.com')).toMatchObject({
        templateKey: 'rejected-application',
      });
      await setStatus(other.id, 'APPROVED').expect(409);
      await setStatus(MISSING, 'REVIEWING').expect(404);
      await api().patch(url(application.id, '/status')).send({ status: 'REJECTED' }).expect(401);
    });

    it('schedules the entry test only when one is open, and says what to expect', async () => {
      const application = await apply();
      await setStatus(application.id, 'REVIEWING').expect(200);
      const none = await setStatus(application.id, 'ASSESSMENT_SCHEDULED').expect(422);
      expect(none.body.code).toBe('ASSESSMENT_NOT_READY');

      await entryTest();
      await setStatus(application.id, 'ASSESSMENT_SCHEDULED').expect(200);
      const email = await lastEmailTo(ctx, 'ada@example.com');
      expect(email).toMatchObject({ templateKey: 'assessment-ready' });
      expect(email?.payload.data).toMatchObject({
        AssessmentTitle: 'Cybersecurity Application Assessment - Cohort 7',
        OpensAt: 'Available now',
        TimeAllowed: '1 hour 30 minutes',
        QuestionCount: '4 questions',
        AttemptsAllowed: '1 attempt',
        PassingScore: '50%',
        WindowSummary: expect.stringContaining('You have 10 days'),
      });
      expect(email?.payload.data.ClosesAt).toContain('30 January 2027');
      expect(email?.payload.html?.ProctoringGuidance).toContain('camera');
    });

    it('moves on after the entry test, never instead of it', async () => {
      const application = await apply();
      const { assessmentId, distributionId } = await entryTest();
      await setStatus(application.id, 'REVIEWING').expect(200);
      await api()
        .post(url(application.id, '/submit-assessment'))
        .send({ applicantEmail: 'ada@example.com' })
        .expect(409);
      await setStatus(application.id, 'ASSESSMENT_SCHEDULED').expect(200);

      const submit = () =>
        api()
          .post(url(application.id, '/submit-assessment'))
          .send({ applicantEmail: 'ada@example.com' });
      const untaken = await submit().expect(409);
      expect(untaken.body.message).toBe('Complete your assessment first.');
      await api()
        .post(url(application.id, '/submit-assessment'))
        .send({ applicantEmail: 'eve@example.com' })
        .expect(404);

      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .send({
          distribution_id: distributionId,
          application_id: application.id,
          applicant_email: 'ada@example.com',
        })
        .expect(200);
      await api()
        .post('/api/v1/assessments/submit')
        .send({ session_id: start.body.data.session_id, assessment_id: assessmentId, answers: {} })
        .expect(200);

      const moved = await submit().expect(200);
      expect(moved.body.data.status).toBe('AWAITING_ADMISSION');
      const repeat = await submit().expect(200);
      expect(repeat.body.data.status).toBe('AWAITING_ADMISSION');
    });

    it('tells the applicant their entry test is in from the moment it is submitted', async () => {
      const application = await apply();
      const { assessmentId, distributionId } = await entryTest();
      await setStatus(application.id, 'REVIEWING').expect(200);
      await setStatus(application.id, 'ASSESSMENT_SCHEDULED').expect(200);
      const own = () => api().get(url(application.id)).set(owner('ada@example.com')).expect(200);

      expect((await own()).body.data.entryTest).toEqual({
        state: 'not_started',
        startedAt: null,
        submittedAt: null,
        distributionId: null,
      });

      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .send({
          distribution_id: distributionId,
          application_id: application.id,
          applicant_email: 'ada@example.com',
        })
        .expect(200);
      expect((await own()).body.data).toMatchObject({
        status: 'ASSESSMENT_SCHEDULED',
        entryTest: {
          state: 'in_progress',
          startedAt: NOW_ISO,
          submittedAt: null,
          distributionId,
        },
      });

      ctx.clock.advance(5 * 60_000);
      await api()
        .post('/api/v1/assessments/submit')
        .send({ session_id: start.body.data.session_id, assessment_id: assessmentId, answers: {} })
        .expect(200);
      // The very next read, with no further request from the applicant's page.
      const submittedAt = new Date(new Date(NOW_ISO).getTime() + 5 * 60_000).toISOString();
      expect((await own()).body.data).toMatchObject({
        status: 'ASSESSMENT_SUBMITTED',
        entryTest: { state: 'submitted', submittedAt },
      });

      // Still true if staff send the application back to the assessment stage.
      await ctx.prisma.application.update({
        where: { id: application.id },
        data: { status: 'ASSESSMENT_SCHEDULED' },
      });
      expect((await own()).body.data).toMatchObject({
        status: 'ASSESSMENT_SCHEDULED',
        entryTest: { state: 'submitted', submittedAt },
      });

      // Staff see it too; someone with only the id does not, and lists leave it out.
      const staff = await api().get(url(application.id)).set(as(admin)).expect(200);
      expect(staff.body.data.entryTest.state).toBe('submitted');
      const anonymous = await api().get(url(application.id)).expect(200);
      expect(anonymous.body.data.entryTest).toBeUndefined();
      const list = await api().get('/api/v1/applications').set(as(admin)).expect(200);
      expect(list.body.data[0].entryTest).toBeUndefined();
    });

    it('changes many at once, leaving those that cannot move', async () => {
      const ada = await apply('ada@example.com');
      const bola = await apply('bola@example.com');
      await setStatus(bola.id, 'REVIEWING').expect(200);

      const res = await api()
        .patch('/api/v1/applications/bulk-status')
        .set(as(admin))
        .send({ applicationIds: [ada.id, bola.id, MISSING], status: 'REVIEWING' })
        .expect(200);
      expect(res.body.data.updatedCount).toBe(1);
      expect(res.body.data.skipped.map((item: { id: string }) => item.id)).toEqual([
        bola.id,
        MISSING,
      ]);
      const rows = await ctx.prisma.application.findMany({ orderBy: { applicantEmail: 'asc' } });
      expect(rows.map((row) => row.status)).toEqual(['REVIEWING', 'REVIEWING']);
      const tutor = await createUser(ctx, Role.TUTOR);
      await api()
        .patch('/api/v1/applications/bulk-status')
        .set(as(tutor))
        .send({ applicationIds: [ada.id], status: 'REJECTED' })
        .expect(403);
    });
  });

  describe('admission', () => {
    it('is accepted only by the applicant, and makes them a numbered student', async () => {
      const application = await offered();
      await api().post(url(application.id, '/accept-admission')).send({}).expect(404);
      await api()
        .post(url(application.id, '/accept-admission'))
        .send({ applicantEmail: 'eve@example.com' })
        .expect(404);

      const res = await api()
        .post(url(application.id, '/accept-admission'))
        .send({ applicantEmail: 'ada@example.com', termsAcceptedAt: '2027-01-20T10:59:00.000Z' })
        .expect(200);
      const student = await ctx.prisma.student.findFirstOrThrow({
        where: { user: { email: 'ada@example.com' } },
      });
      expect(student).toMatchObject({
        studentNumber: 'HTA/2027/000001',
        status: StudentStatus.ONBOARDING,
        cohortId,
        trackId,
      });
      // The student record carries the application it came from, and the detail returns it.
      expect(student.applicationId).toBe(application.id);
      const detail = await api().get(`/api/v1/students/${student.id}`).set(as(admin)).expect(200);
      expect(detail.body.data.applicationId).toBe(application.id);
      expect(res.body.data).toMatchObject({
        status: 'ADMISSION_ACCEPTED',
        metadata: {
          studentId: student.id,
          termsAcceptedAt: '2027-01-20T10:59:00.000Z',
          termsAcceptedVersion: '1.0',
        },
      });
      const email = await lastEmailTo(ctx, 'ada@example.com');
      expect(email).toMatchObject({ templateKey: 'onboarding' });
      expect(email?.payload.data).toMatchObject({
        // The track in the track's place (it once held the cohort's name), and real dates only.
        ProgrammeName: 'Cybersecurity Training Programme',
        AdmissionSummary:
          'You have been admitted into the Cybersecurity track of Cohort 7, which runs for 6 months, from 1 March 2027 to 1 September 2027.',
        OnboardingFormUrl: expect.stringContaining(`/application/portal/${application.id}`),
      });
      expect(emailFaults('onboarding', email!.payload)).toEqual([]);

      await api()
        .post(url(application.id, '/accept-admission'))
        .set(owner('ada@example.com'))
        .expect(409);
      const next = await accepted('bola@example.com');
      const second = await ctx.prisma.student.findFirstOrThrow({
        where: { user: { email: 'bola@example.com' } },
      });
      expect(second.studentNumber).toBe('HTA/2027/000002');
      expect(next.id).toBeDefined();

      // Someone who has accepted cannot apply again.
      const reapply = await api()
        .post('/api/v1/applications')
        .set(as(admin))
        .send(body('ada@example.com'))
        .expect(409);
      expect(reapply.body.code).toBe('ALREADY_APPLIED');
    });

    it('can be declined, once there is an offer', async () => {
      const early = await apply('bola@example.com');
      await api()
        .post(url(early.id, '/decline-admission'))
        .set(owner('bola@example.com'))
        .expect(409);

      const application = await offered();
      const res = await api()
        .post(url(application.id, '/decline-admission'))
        .send({ applicantEmail: 'ada@example.com' })
        .expect(200);
      expect(res.body.data.status).toBe('ADMISSION_REJECTED');
      expect(res.body.data.metadata.admissionDeclinedAt).toBe(new Date(NOW).toISOString());
      expect(await ctx.prisma.student.count()).toBe(0);
    });
  });

  describe('onboarding', () => {
    it('takes PDFs and contacts from the applicant; approving every document verifies, and enrolling welcomes', async () => {
      const application = await accepted();
      const email = 'ada@example.com';

      await upload(application.id, 'eve@example.com').expect(404);
      await upload(application.id, email, { contentType: 'image/png', base64Data: PNG }).expect(
        400,
      );
      await upload(application.id, email, { base64Data: PNG }).expect(400);
      const first = await upload(application.id, email).expect(200);
      ctx.clock.advance(1000);
      const second = await upload(application.id, email, {
        fileName: 'degree.pdf',
        contentType: undefined,
        metadata: { type: 'degree-certificate' },
      }).expect(200);
      ctx.clock.set(NOW);
      expect(first.body.data.documents).toHaveLength(1);
      const [degree, passport] = second.body.data.documents as {
        id: string;
        fileName: string;
        fileKey: string;
        ocr: { status: string };
        review: { status: string };
      }[];
      expect(passport.fileName).toMatch(/^ada-obi_passport_2027-01-20T11-00-00\.000Z\.pdf$/);
      expect(degree.fileName).toContain('ada-obi_degree-certificate_');
      expect(passport).toMatchObject({ ocr: { status: 'pending' }, review: { status: 'pending' } });
      expect(storage.files.has(passport.fileKey)).toBe(true);
      expect(passport.fileKey).toContain(`applications/${application.id}/onboarding/`);

      const onboarding = (overrides: Record<string, unknown> = {}) =>
        api()
          .post(url(application.id, '/onboarding'))
          .send({ applicantEmail: email, emergencyContacts: contacts, ...overrides });
      await onboarding({ emergencyContacts: contacts.slice(0, 1) }).expect(400);
      await onboarding({ applicantEmail: 'eve@example.com' }).expect(404);
      const done = await onboarding().expect(200);
      expect(done.body.data.metadata).toMatchObject({
        onboardingCompleted: true,
        emergencyContactCount: 2,
      });
      await onboarding().expect(409);
      const student = await ctx.prisma.student.findFirstOrThrow({
        include: { emergencyContacts: true },
      });
      expect(student.status).toBe(StudentStatus.ONBOARDING_SUBMITTED);
      expect(student.emergencyContacts).toHaveLength(2);
      // Handing the form in is acknowledged. Nothing has been reviewed, so nobody is welcomed.
      const received = await lastEmailTo(ctx, email);
      expect(received).toMatchObject({
        templateKey: 'onboarding-received',
        subject: 'Onboarding Documents Received - Heirs Tech Academy',
      });
      expect(received?.payload.data).toMatchObject({
        ReceivedSummary: 'your onboarding form and 2 documents',
        ProgrammeName: 'Cybersecurity Training Programme',
      });
      expect(new URL(received?.payload.data.PortalUrl as string).pathname).toBe(
        `/application/portal/${application.id}`,
      );
      expect(emailFaults('onboarding-received', received!.payload)).toEqual([]);
      const welcomes = () =>
        ctx.prisma.emailOutbox.count({ where: { templateKey: 'onboarding-complete' } });
      expect(await welcomes()).toBe(0);

      // One approved, one still waiting: nothing moves yet.
      await api()
        .patch(url(application.id, `/documents/${passport.id}/review`))
        .set(as(admin))
        .send({ status: 'approved' })
        .expect(200);
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_SUBMITTED');
      const reviewed = await api()
        .patch(url(application.id, `/documents/${degree.id}/review`))
        .set(as(admin))
        .send({ status: 'approved' })
        .expect(200);
      expect(reviewed.body.data.documents[0].review).toMatchObject({
        status: 'approved',
        reviewedBy: admin.id,
      });
      // Everything sent is approved, but none of it is a required document. No status button
      // gets past that; helping the student send them in does.
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_SUBMITTED');
      for (const status of ['ONBOARDING_ACCEPTED', 'ENROLLED']) {
        const refused = await api()
          .patch(`/api/v1/students/${student.id}`)
          .set(as(admin))
          .send({ status })
          .expect(409);
        expect(refused.body.code).toBe('DOCUMENTS_NOT_APPROVED');
        expect(refused.body.message).toContain('Code of conduct form');
      }
      const verification = () =>
        api()
          .get(`/api/v1/students/${student.id}/documents/verification`)
          .set(as(admin))
          .expect(200);
      expect((await verification()).body.data.enrolment).toMatchObject({
        ready: false,
        missing: REQUIRED.map((type) => ({ type })),
      });
      await helpWithDocuments(application.id);
      expect((await verification()).body.data.enrolment).toMatchObject({
        ready: true,
        missing: [],
      });
      // Every document approved: verified, not enrolled. Enrolling is the admin's next step.
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe(
        StudentStatus.ONBOARDING_ACCEPTED,
      );
      const stored = await ctx.prisma.application.findUniqueOrThrow({
        where: { id: application.id },
      });
      expect(stored.metadata).toMatchObject({ documentsApprovedAt: new Date(NOW).toISOString() });
      expect(await welcomes()).toBe(0);
      expect((await lastEmailTo(ctx, email))?.templateKey).toBe('onboarding-received');

      const enrol = () =>
        api().patch(`/api/v1/students/${student.id}`).set(as(admin)).send({ status: 'ENROLLED' });
      await enrol().expect(200);
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe(StudentStatus.ENROLLED);
      const welcome = await ctx.prisma.emailOutbox.findFirstOrThrow({
        where: { templateKey: 'onboarding-complete', toEmail: email },
      });
      const payload = ctx.outbox.openPayload(welcome.payloadEnc!);
      expect(welcome.subject).toBe('Welcome to Heirs Tech Academy - You Are Enrolled');
      // They registered with an email alone, so the welcome is where they choose a password.
      expect(payload.data.ActionLabel).toBe('Set Your Password');
      const setUp = new URL(payload.data.ActionUrl);
      expect(setUp.pathname).toBe('/reset-password');
      const chosen = 'Welcome-Aboard-2027!';
      await api()
        .post('/api/v1/auth/reset-password')
        .send({ token: setUp.searchParams.get('token'), password: chosen })
        .expect(200);
      expect((await login(ctx, email, chosen)).status).toBe(200);
      expect(payload.html?.EnrolmentDetails).toContain('<li>Student number: HTA/2027/000001</li>');
      expect(payload.html?.EnrolmentDetails).toContain('<li>Track: Cybersecurity</li>');
      expect(payload.html?.EnrolmentDetails).toContain('<li>Cohort: Cohort 7</li>');
      expect(emailFaults('onboarding-complete', payload)).toEqual([]);

      // Once only: withdrawn and enrolled again, or enrolled twice, sends nothing more.
      await enrol().expect(200);
      await api()
        .patch(`/api/v1/students/${student.id}`)
        .set(as(admin))
        .send({ status: 'WITHDRAWN' })
        .expect(200);
      await enrol().expect(200);
      expect(await welcomes()).toBe(1);
    });

    it('verifies the same way whether documents are approved one by one or together', async () => {
      const email = 'ada@example.com';
      const application = await accepted(email);
      let uploaded = await upload(application.id, email, {
        metadata: { type: REQUIRED[0] },
      }).expect(200);
      for (const type of REQUIRED.slice(1)) {
        uploaded = await upload(application.id, email, { metadata: { type } }).expect(200);
      }
      const ids = (uploaded.body.data.documents as { id: string }[]).map((doc) => doc.id);
      expect(ids).toHaveLength(3);
      await api()
        .post(url(application.id, '/onboarding'))
        .send({ applicantEmail: email, emergencyContacts: contacts })
        .expect(200);
      const account = () => ctx.prisma.user.findFirstOrThrow({ where: { email } });
      await ctx.prisma.user.update({
        where: { id: (await account()).id },
        data: { status: UserStatus.PENDING },
      });

      await api()
        .patch(url(application.id, '/documents/bulk-review'))
        .set(as(admin))
        .send({ documentIds: ids, status: 'approved' })
        .expect(200);
      const student = await ctx.prisma.student.findFirstOrThrow();
      expect(student.status).toBe(StudentStatus.ONBOARDING_ACCEPTED);
      // Not enrolled yet, so not welcomed and not let in yet either.
      expect(
        await ctx.prisma.emailOutbox.count({ where: { templateKey: 'onboarding-complete' } }),
      ).toBe(0);
      expect((await account()).status).toBe(UserStatus.PENDING);

      // A second look that rejects a document sends a verified student back.
      await api()
        .patch(url(application.id, `/documents/${ids[0]}/review`))
        .set(as(admin))
        .send({ status: 'rejected', rejectionReason: 'Wrong person' })
        .expect(200);
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_REJECTED');
      await api()
        .patch(url(application.id, `/documents/${ids[0]}/review`))
        .set(as(admin))
        .send({ status: 'approved' })
        .expect(200);
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_ACCEPTED');

      await api()
        .patch(`/api/v1/students/${student.id}`)
        .set(as(admin))
        .send({ status: 'ENROLLED' })
        .expect(200);
      expect((await account()).status).toBe(UserStatus.ACTIVE);
      expect(
        await ctx.prisma.emailOutbox.count({ where: { templateKey: 'onboarding-complete' } }),
      ).toBe(1);
    });

    it('lets an admin replace a rejected document for the student, but not skip its review', async () => {
      const application = await accepted();
      await helpWithDocuments(application.id);
      const student = await ctx.prisma.student.findFirstOrThrow();
      expect(student.status).toBe('ONBOARDING_ACCEPTED');
      const enrol = () =>
        api().patch(`/api/v1/students/${student.id}`).set(as(admin)).send({ status: 'ENROLLED' });
      const [first] = await ctx.prisma.applicationDocument.findMany({
        where: { applicationId: application.id, fileName: { contains: 'code-of-conduct' } },
      });
      expect(first.ocrMetadata).toMatchObject({ uploadedBy: admin.id });
      await api()
        .patch(url(application.id, `/documents/${first.id}/review`))
        .set(as(admin))
        .send({ status: 'rejected', rejectionReason: 'Unsigned' })
        .expect(200);
      expect((await enrol().expect(409)).body.message).toContain('1 rejected');
      // Withdrawing first is not a way round it either.
      await api()
        .patch(`/api/v1/students/${student.id}`)
        .set(as(admin))
        .send({ status: 'WITHDRAWN' })
        .expect(200);
      await enrol().expect(409);

      const sent = await api()
        .post(url(application.id, '/onboarding/documents'))
        .set(as(admin))
        .send({
          fileName: 'signed.pdf',
          base64Data: PDF,
          metadata: { type: 'code_of_conduct' },
        })
        .expect(200);
      const docs = sent.body.data.documents as { id: string; review: { status: string } }[];
      expect(docs).toHaveLength(3);
      expect(docs.map((doc) => doc.id)).not.toContain(first.id);
      const waiting = docs.find((doc) => doc.review.status === 'pending')!;
      expect((await enrol().expect(409)).body.message).toContain('1 waiting for review');
      await api()
        .patch(url(application.id, `/documents/${waiting.id}/review`))
        .set(as(admin))
        .send({ status: 'approved' })
        .expect(200);
      await enrol().expect(200);

      // Only admins may do this without the applicant's email.
      const tutor = await createUser(ctx, Role.TUTOR);
      await api()
        .post(url(application.id, '/onboarding/documents'))
        .set(as(tutor))
        .send({ fileName: 'x.pdf', base64Data: PDF, metadata: { type: 'code_of_conduct' } })
        .expect(404);
    });

    it('keeps one waiting file per kind, however often the form is sent', async () => {
      const email = 'ada@example.com';
      const application = await accepted(email);
      const kinds = ['passport', 'code-of-conduct', 'media-consent'];
      const other = Buffer.from('%PDF-1.4 a different document').toString('base64');
      const send = (kind: string, base64Data = PDF) =>
        upload(application.id, email, {
          fileName: `${kind}.pdf`,
          base64Data,
          metadata: { type: kind },
        }).expect(200);
      type Doc = { id: string; fileKey: string; review: { status: string } };

      for (const kind of kinds) await send(kind);
      const first = (await send(kinds[0])).body.data.documents as Doc[];
      expect(first).toHaveLength(3);
      const keys = first.map((doc) => doc.fileKey).sort();
      expect(storage.files.size).toBe(3);

      // The whole form sent again with the same files: the same three rows, nothing re-stored.
      ctx.clock.advance(60_000);
      for (const kind of kinds) await send(kind);
      const again = (await send(kinds[2])).body.data.documents as Doc[];
      expect(again.map((doc) => doc.id).sort()).toEqual(first.map((doc) => doc.id).sort());
      expect([...storage.files.keys()].sort()).toEqual(keys);

      // A different file for a kind takes the old one's place, in the table and in storage.
      const passport = await ctx.prisma.applicationDocument.findFirstOrThrow({
        where: { applicationId: application.id, fileName: { contains: '_passport_' } },
      });
      const replaced = (await send('passport', other)).body.data.documents as Doc[];
      expect(replaced).toHaveLength(3);
      expect(replaced.map((doc) => doc.id)).not.toContain(passport.id);
      expect(storage.files.has(passport.fileKey)).toBe(false);
      expect(storage.files.size).toBe(3);

      // A reviewed file is history: a new upload of its kind sits beside it.
      const current = replaced.find((doc) => !first.some((old) => old.id === doc.id))!;
      await api()
        .patch(url(application.id, `/documents/${current.id}/review`))
        .set(as(admin))
        .send({ status: 'rejected', rejectionReason: 'Expired' })
        .expect(200);
      const beside = (await send('passport')).body.data.documents as Doc[];
      expect(beside).toHaveLength(4);
      expect(beside.find((doc) => doc.id === current.id)?.review.status).toBe('rejected');
      expect(storage.files.size).toBe(4);
      ctx.clock.set(NOW);
    });

    it('sends rejected documents back, and takes the replacements', async () => {
      const application = await accepted();
      const email = 'ada@example.com';
      const degreeFile = { fileName: 'degree.pdf', metadata: { type: 'degree-certificate' } };
      ctx.clock.advance(-1000);
      await upload(application.id, email).expect(200);
      ctx.clock.set(NOW);
      const uploaded = await upload(application.id, email, degreeFile).expect(200);
      // Newest first: the passport is ids[1] and is the one rejected below.
      const ids = (uploaded.body.data.documents as { id: string }[]).map((doc) => doc.id);
      expect(ids).toHaveLength(2);
      await api()
        .post(url(application.id, '/onboarding'))
        .send({ applicantEmail: email, emergencyContacts: contacts })
        .expect(200);

      const review = (payload: Record<string, unknown>) =>
        api().patch(url(application.id, '/documents/bulk-review')).set(as(admin)).send(payload);
      const noReason = await review({ documentIds: ids, status: 'rejected' }).expect(400);
      expect(noReason.body.field).toBe('rejectionReason');
      await review({ documentIds: [ids[0], MISSING], status: 'approved' }).expect(404);
      await review({ documentIds: [ids[0]], status: 'approved' }).expect(200);
      await review({
        documentIds: [ids[1]],
        status: 'rejected',
        rejectionReason: 'The scan is unreadable',
      }).expect(200);

      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_REJECTED');
      const mail = await lastEmailTo(ctx, email);
      expect(mail).toMatchObject({ templateKey: 'document-rejection' });
      expect(mail?.payload.data.RejectedDocuments).toContain('The scan is unreadable');

      const resubmit = () =>
        api().post(url(application.id, '/onboarding/resubmit')).send({ applicantEmail: email });
      await resubmit().expect(409);
      // Only the applicant removes a document, and only a rejected one.
      await api()
        .delete(url(application.id, `/documents/${ids[1]}`))
        .expect(404);
      await api()
        .delete(url(application.id, `/documents/${ids[0]}`))
        .query({ applicantEmail: email })
        .expect(409);
      const rejected = await ctx.prisma.applicationDocument.findUniqueOrThrow({
        where: { id: ids[1] },
      });
      const removed = await api()
        .delete(url(application.id, `/documents/${ids[1]}`))
        .query({ applicantEmail: email })
        .expect(200);
      expect(removed.body.data.documents).toHaveLength(1);
      expect(storage.files.has(rejected.fileKey)).toBe(false);

      await upload(application.id, email, { fileName: 'degree.pdf' }).expect(200);
      await resubmit().expect(200);
      expect((await ctx.prisma.student.findFirstOrThrow()).status).toBe('ONBOARDING_SUBMITTED');
      await resubmit().expect(409);
    });

    it('goes back to waiting when the last rejection is undone but a document is still missing', async () => {
      const email = 'ada@example.com';
      const application = await accepted(email);
      const uploaded = await upload(application.id, email, {
        metadata: { type: REQUIRED[0] },
      }).expect(200);
      const [{ id: documentId }] = uploaded.body.data.documents as { id: string }[];
      const review = (body: Record<string, unknown>) =>
        api()
          .patch(url(application.id, `/documents/${documentId}/review`))
          .set(as(admin))
          .send(body)
          .expect(200);
      const reject = () => review({ status: 'rejected', rejectionReason: 'Unreadable' });
      const student = () => ctx.prisma.student.findFirstOrThrow();
      const emails = () => ctx.prisma.emailOutbox.count({ where: { toEmail: email } });

      // Before the onboarding form is handed in, and after.
      await reject();
      expect((await student()).status).toBe('ONBOARDING_REJECTED');
      let sent = await emails();
      await review({ status: 'approved' });
      expect((await student()).status).toBe('ONBOARDING');
      expect(await emails()).toBe(sent);

      await api()
        .post(url(application.id, '/onboarding'))
        .send({ applicantEmail: email, emergencyContacts: contacts })
        .expect(200);
      await reject();
      expect((await student()).status).toBe('ONBOARDING_REJECTED');
      sent = await emails();
      await review({ status: 'approved' });
      expect((await student()).status).toBe('ONBOARDING_SUBMITTED');
      expect(await emails()).toBe(sent);

      // What is missing can still come in, and then the student is verified, not enrolled.
      await helpWithDocuments(application.id);
      expect((await student()).status).toBe('ONBOARDING_ACCEPTED');
    });

    it('is closed until the offer is accepted', async () => {
      const application = await offered();
      await upload(application.id, 'ada@example.com').expect(409);
      await api()
        .post(url(application.id, '/onboarding'))
        .send({ applicantEmail: 'ada@example.com', emergencyContacts: contacts })
        .expect(409);
    });
  });

  describe('admin edits', () => {
    it('corrects details and attaches files, but cannot rewrite who the application belongs to', async () => {
      const application = await apply();
      const patched = await api()
        .patch(url(application.id))
        .set(as(admin))
        .send({ firstName: '<b>Adaeze</b>', phone: null, metadata: { referredBy: 'Alumni' } })
        .expect(200);
      expect(patched.body.data).toMatchObject({
        firstName: 'Adaeze',
        phone: null,
        metadata: { userId: application.metadata.userId, referredBy: 'Alumni' },
      });
      const hijack = await api()
        .patch(url(application.id))
        .set(as(admin))
        .send({ metadata: { userId: admin.id } })
        .expect(400);
      expect(hijack.body.field).toBe('metadata');

      const attached = await api()
        .post(url(application.id, '/documents'))
        .set(as(admin))
        .send({ fileName: 'photo.png', contentType: 'image/png', base64Data: PNG })
        .expect(200);
      expect(attached.body.data.documents[0]).toMatchObject({
        fileType: 'image/png',
        ocr: null,
        review: null,
      });
      await api()
        .post(url(application.id, '/documents'))
        .set(owner('ada@example.com'))
        .send({ fileName: 'photo.png', contentType: 'image/png', base64Data: PNG })
        .expect(401);
      await api()
        .post(url(application.id, '/notes'))
        .set(as(admin))
        .send({ note: 'x' })
        .expect(400);
    });
  });
});
