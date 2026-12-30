import request from 'supertest';
import {
  ApplicationStatus,
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import { CohortsService } from '../src/modules/cohorts/cohorts.service';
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

describe('Cohorts', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let trackId: string;
  let otherTrackId: string;
  let formId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    const track = (name: string) =>
      ctx.prisma.track.create({
        data: { name, description: `${name} track`, status: TrackStatus.ACTIVE, syllabus: [] },
      });
    trackId = (await track('Cybersecurity')).id;
    otherTrackId = (await track('Cloud')).id;
    formId = (await ctx.prisma.applicationForm.create({ data: { name: 'Apply', fields: [] } })).id;
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const body = (overrides: Record<string, unknown> = {}) => ({
    name: 'Cohort 7',
    description: 'The seventh intake',
    tracks: [trackId],
    startDate: '2027-03-01',
    endDate: '2027-09-01',
    maxStudents: 30,
    ...overrides,
  });
  const create = (overrides: Record<string, unknown> = {}, user = admin) =>
    api().post('/api/v1/cohorts').set(as(user)).send(body(overrides));
  const patch = (id: string, changes: Record<string, unknown>) =>
    api().patch(`/api/v1/cohorts/${id}`).set(as(admin)).send(changes);

  /** A tutor, signed in, teaching on the given track. */
  async function tutorOn(track: string): Promise<TestUser> {
    const user = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: user.id, tracks: { create: { trackId: track, role: 'Lead' } } },
    });
    return user;
  }

  describe('creating', () => {
    it('creates a draft with its tracks', async () => {
      const res = await create().expect(201);
      expect(res.body.data).toMatchObject({
        name: 'Cohort 7',
        status: 'DRAFT',
        acceptingApplications: false,
        maxStudents: 30,
        students: 0,
        applicantCount: 0,
        applicationForm: null,
        startDate: '2027-03-01T00:00:00.000Z',
        tutors: [],
      });
      expect(res.body.data.tracks).toEqual([
        {
          id: trackId,
          name: 'Cybersecurity',
          description: 'Cybersecurity track',
          status: 'ACTIVE',
          tutors: [],
        },
      ]);
    });

    it('checks dates, size, tracks and the form', async () => {
      const backwards = await create({ endDate: '2027-02-01' });
      expect(backwards.status).toBe(400);
      expect(backwards.body.field).toBe('endDate');

      expect((await create({ maxStudents: 9 })).status).toBe(400);
      expect((await create({ startDate: 'soon' })).status).toBe(400);

      const noTrack = await create({ tracks: [MISSING] });
      expect(noTrack.status).toBe(400);
      expect(noTrack.body.field).toBe('tracks');

      const noForm = await create({ applicationFormId: MISSING });
      expect(noForm.status).toBe(400);
      expect(noForm.body.field).toBe('applicationFormId');
    });

    it('lets only a super admin create a cohort that has already started', async () => {
      const refused = await create({ startDate: '2027-01-10' });
      expect(refused.status).toBe(403);
      // Today counts as not yet started.
      await create({ startDate: '2027-01-20' }).expect(201);
      const superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
      await create({ startDate: '2027-01-10', name: 'Backfilled' }, superAdmin).expect(201);
    });

    it('is for admins', async () => {
      await api().post('/api/v1/cohorts').send(body()).expect(401);
      const tutor = await tutorOn(trackId);
      await create({}, tutor).expect(403);
    });
  });

  describe('taking applications', () => {
    it('needs an active form and a closing date that has not passed', async () => {
      const noForm = await create({ acceptingApplications: true });
      expect(noForm.status).toBe(400);
      expect(noForm.body.field).toBe('applicationFormId');

      await ctx.prisma.applicationForm.update({ where: { id: formId }, data: { isActive: false } });
      const inactive = await create({ acceptingApplications: true, applicationFormId: formId });
      expect(inactive.status).toBe(400);
      expect(inactive.body.message).toBe(
        'The application form must be active before applications open.',
      );
      await ctx.prisma.applicationForm.update({ where: { id: formId }, data: { isActive: true } });

      const closed = await create({
        acceptingApplications: true,
        applicationFormId: formId,
        applicationStartAt: '2027-01-01T00:00:00Z',
        applicationEndAt: '2027-01-15T00:00:00Z',
      });
      expect(closed.status).toBe(400);
      expect(closed.body.field).toBe('applicationEndAt');

      const backwards = await create({
        applicationStartAt: '2027-02-10T00:00:00Z',
        applicationEndAt: '2027-02-01T00:00:00Z',
      });
      expect(backwards.status).toBe(400);

      const open = await create({
        acceptingApplications: true,
        applicationFormId: formId,
        applicationStartAt: '2027-01-15T00:00:00Z',
        applicationEndAt: '2027-02-15T00:00:00Z',
      }).expect(201);
      expect(open.body.data).toMatchObject({
        acceptingApplications: true,
        applicationEndAt: '2027-02-15T00:00:00.000Z',
        applicationForm: { id: formId, name: 'Apply', isActive: true },
      });
    });

    it('applies the same rules to a change, against what is already stored', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      const noForm = await patch(id, { acceptingApplications: true });
      expect(noForm.status).toBe(400);

      await patch(id, { applicationFormId: formId, acceptingApplications: true }).expect(200);
      // Taking the form away while applications are open is refused.
      const detach = await patch(id, { applicationFormId: null });
      expect(detach.status).toBe(400);
      const closed = await patch(id, { acceptingApplications: false, applicationFormId: null });
      expect(closed.body.data).toMatchObject({
        acceptingApplications: false,
        applicationForm: null,
      });
    });

    it('closes applications once the deadline passes', async () => {
      const id = (
        await create({
          acceptingApplications: true,
          applicationFormId: formId,
          applicationEndAt: '2027-01-21T00:00:00Z',
        }).expect(201)
      ).body.data.id as string;
      const openEnded = (
        await create({ name: 'Rolling', acceptingApplications: true, applicationFormId: formId })
      ).body.data.id as string;

      expect(await ctx.app.get(CohortsService).closeExpiredApplications()).toBe(0);
      ctx.clock.set('2027-01-21T01:00:00+01:00');
      const manual = await api()
        .post('/api/v1/cohorts/close-expired-applications')
        .set(as(admin))
        .expect(200);
      expect(manual.body.data).toEqual({ closedCount: 1 });

      const after = await api().get(`/api/v1/cohorts/${id}`).set(as(admin));
      expect(after.body.data.acceptingApplications).toBe(false);
      // No closing date means it stays open.
      const rolling = await api().get(`/api/v1/cohorts/${openEnded}`).set(as(admin));
      expect(rolling.body.data.acceptingApplications).toBe(true);
    });
  });

  describe('changing', () => {
    it('keeps one cohort active at a time', async () => {
      const first = (
        await create({
          status: 'ACTIVE',
          acceptingApplications: true,
          applicationFormId: formId,
        }).expect(201)
      ).body.data.id as string;
      const second = (await create({ name: 'Cohort 8' }).expect(201)).body.data.id as string;

      const activated = await patch(second, { status: 'ACTIVE' }).expect(200);
      expect(activated.body.data.status).toBe('ACTIVE');
      const earlier = await api().get(`/api/v1/cohorts/${first}`).set(as(admin));
      expect(earlier.body.data).toMatchObject({
        status: 'COMPLETED',
        acceptingApplications: false,
      });

      // Creating one already active does the same.
      await create({ name: 'Cohort 9', status: 'ACTIVE' }).expect(201);
      expect(await ctx.prisma.cohort.count({ where: { status: CohortStatus.ACTIVE } })).toBe(1);
    });

    it('stops applications when a cohort is completed', async () => {
      const id = (
        await create({ acceptingApplications: true, applicationFormId: formId }).expect(201)
      ).body.data.id as string;
      const both = await patch(id, { status: 'COMPLETED', acceptingApplications: true });
      expect(both.status).toBe(400);
      const done = await patch(id, { status: 'COMPLETED' }).expect(200);
      expect(done.body.data).toMatchObject({ status: 'COMPLETED', acceptingApplications: false });
    });

    it('adds and removes tracks, but not one with people on it', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      const both = await patch(id, { tracks: [trackId, otherTrackId] }).expect(200);
      expect(both.body.data.tracks.map((t: { name: string }) => t.name)).toEqual([
        'Cybersecurity',
        'Cloud',
      ]);

      await ctx.prisma.application.create({
        data: {
          applicantEmail: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          status: ApplicationStatus.PENDING,
          cohortId: id,
          trackId,
        },
      });
      const blocked = await patch(id, { tracks: [otherTrackId] });
      expect(blocked.status).toBe(409);
      expect(blocked.body.field).toBe('tracks');

      await ctx.prisma.application.deleteMany();
      const swapped = await patch(id, { tracks: [otherTrackId] }).expect(200);
      expect(swapped.body.data.tracks).toHaveLength(1);
      expect((await patch(id, { tracks: [MISSING] })).status).toBe(400);
    });

    it('checks a change against the stored dates and the students already there', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      const early = await patch(id, { endDate: '2027-02-01' });
      expect(early.status).toBe(400);
      expect(early.body.field).toBe('endDate');

      const learner = await insertUser(ctx, Role.STUDENT);
      await ctx.prisma.student.update({ where: { userId: learner.id }, data: { cohortId: id } });
      const tooSmall = await patch(id, { maxStudents: 0 });
      expect(tooSmall.status).toBe(400);
      const renamed = await patch(id, { name: 'Cohort Seven', maxStudents: 1 }).expect(200);
      expect(renamed.body.data).toMatchObject({
        name: 'Cohort Seven',
        maxStudents: 1,
        students: 1,
      });
      await patch(MISSING, { name: 'x' }).expect(404);
    });
  });

  describe('reading', () => {
    it('filters the list and scopes it for tutors', async () => {
      const mine = (await create().expect(201)).body.data.id as string;
      await create({ name: 'Cloud intake', tracks: [otherTrackId], status: 'UPCOMING' }).expect(
        201,
      );

      const all = await api().get('/api/v1/cohorts').set(as(admin)).expect(200);
      expect(all.body.pagination.total).toBe(2);
      const upcoming = await api().get('/api/v1/cohorts?status=UPCOMING').set(as(admin));
      expect(upcoming.body.data.map((c: { name: string }) => c.name)).toEqual(['Cloud intake']);
      const byTrack = await api().get(`/api/v1/cohorts?trackId=${trackId}`).set(as(admin));
      expect(byTrack.body.data.map((c: { id: string }) => c.id)).toEqual([mine]);
      const search = await api().get('/api/v1/cohorts?search=cloud&accepting=false').set(as(admin));
      expect(search.body.pagination.total).toBe(1);

      const tutor = await tutorOn(trackId);
      const theirs = await api().get('/api/v1/cohorts').set(as(tutor)).expect(200);
      expect(theirs.body.data.map((c: { id: string }) => c.id)).toEqual([mine]);
      expect(theirs.body.data[0].tutors[0]).toMatchObject({
        role: 'Lead',
        trackName: 'Cybersecurity',
        tutor: { user: { email: tutor.email } },
      });

      const student = await createUser(ctx, Role.STUDENT);
      await api().get('/api/v1/cohorts').set(as(student)).expect(403);
      await api().get('/api/v1/cohorts').expect(401);
    });

    it('gives an applicant what they need to apply, and hides drafts', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      await tutorOn(trackId);
      await api().get(`/api/v1/cohorts/${id}`).expect(404);

      await patch(id, { status: 'UPCOMING' }).expect(200);
      const visitor = await api().get(`/api/v1/cohorts/${id}`).expect(200);
      expect(visitor.body.data).toMatchObject({ name: 'Cohort 7', status: 'UPCOMING' });
      expect(visitor.body.data.tracks).toEqual([
        {
          id: trackId,
          name: 'Cybersecurity',
          description: 'Cybersecurity track',
          status: 'ACTIVE',
        },
      ]);
      for (const key of ['tutors', 'students', 'applicantCount', 'maxStudents', 'instructorName']) {
        expect(visitor.body.data).not.toHaveProperty(key);
      }
      expect(JSON.stringify(visitor.body)).not.toContain('@example.com');

      // A tutor from another track is a visitor here too.
      const outsider = await tutorOn(otherTrackId);
      const outside = await api().get(`/api/v1/cohorts/${id}`).set(as(outsider)).expect(200);
      expect(outside.body.data).not.toHaveProperty('students');
      const full = await api().get(`/api/v1/cohorts/${id}`).set(as(admin)).expect(200);
      expect(full.body.data.tutors).toHaveLength(1);
    });

    it('lists the students of a cohort for its staff', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      const place = async (email: string, status: StudentStatus, firstName?: string) => {
        const user = await insertUser(ctx, Role.STUDENT, { email, firstName });
        await ctx.prisma.student.update({
          where: { userId: user.id },
          data: { cohortId: id, trackId, status },
        });
        return user;
      };
      await place('zainab@example.com', StudentStatus.ENROLLED, 'Zainab');
      const unnamed = await place('ada@example.com', StudentStatus.ONBOARDING);
      // Made from an application, before a profile was filled in.
      await ctx.prisma.profile.update({
        where: { userId: unnamed.id },
        data: { firstName: '', lastName: '' },
      });
      await ctx.prisma.application.create({
        data: {
          applicantEmail: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          phone: '0801',
        },
      });
      await insertUser(ctx, Role.STUDENT, { email: 'elsewhere@example.com' });

      const all = await api().get(`/api/v1/cohorts/${id}/students`).set(as(admin)).expect(200);
      expect(all.body.pagination.total).toBe(2);
      const ada = all.body.data.find((s: { status: string }) => s.status === 'ONBOARDING');
      expect(ada).toMatchObject({
        user: {
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          phone: '0801',
          avatarUrl: null,
        },
        cohort: { id, name: 'Cohort 7' },
        track: { id: trackId, name: 'Cybersecurity' },
        progress: { enrollmentCount: 0, completedCount: 0, averageScore: null, enrollments: [] },
      });
      // Reading the list wrote nothing.
      const profile = await ctx.prisma.profile.findUniqueOrThrow({ where: { userId: unnamed.id } });
      expect(profile.firstName).toBe('');

      const filtered = await api()
        .get(`/api/v1/cohorts/${id}/students?status=ONBOARDING,ONBOARDING_SUBMITTED`)
        .set(as(admin));
      expect(filtered.body.pagination.total).toBe(1);
      const found = await api().get(`/api/v1/cohorts/${id}/students?search=zai`).set(as(admin));
      expect(found.body.data[0].user.firstName).toBe('Zainab');
      expect(
        (await api().get(`/api/v1/cohorts/${id}/students?search=z`).set(as(admin))).status,
      ).toBe(400);
      expect(
        (await api().get(`/api/v1/cohorts/${id}/students?status=GONE`).set(as(admin))).status,
      ).toBe(400);

      const teacher = await tutorOn(trackId);
      await api().get(`/api/v1/cohorts/${id}/students`).set(as(teacher)).expect(200);
      const outsider = await tutorOn(otherTrackId);
      await api().get(`/api/v1/cohorts/${id}/students`).set(as(outsider)).expect(403);
      const student = await createUser(ctx, Role.STUDENT);
      await api().get(`/api/v1/cohorts/${id}/students`).set(as(student)).expect(403);
      await api().get(`/api/v1/cohorts/${MISSING}/students`).set(as(admin)).expect(404);
    });
  });
});
