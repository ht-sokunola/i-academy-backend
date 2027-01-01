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
  let superAdmin: TestUser;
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
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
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
    entryTestStartAt: '2027-01-15T08:00:00Z',
    entryTestEndAt: '2027-12-31T17:00:00Z',
    ...overrides,
  });
  const create = (overrides: Record<string, unknown> = {}, user = admin) =>
    api().post('/api/v1/cohorts').set(as(user)).send(body(overrides));
  const patch = (id: string, changes: Record<string, unknown>, user = admin) =>
    api().patch(`/api/v1/cohorts/${id}`).set(as(user)).send(changes);
  const stored = (id: string) => ctx.prisma.cohort.findUniqueOrThrow({ where: { id } });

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

    it('needs the entry test to open, and to close after applications do', async () => {
      const settings = {
        acceptingApplications: true,
        applicationFormId: formId,
        applicationEndAt: '2027-02-15T00:00:00Z',
      };
      const field = async (changes: Record<string, unknown>) =>
        (await create({ ...settings, ...changes })).body.field as string;
      expect(await field({ entryTestStartAt: undefined })).toBe('entryTestStartAt');
      expect(await field({ entryTestEndAt: undefined })).toBe('entryTestEndAt');
      expect(await field({ entryTestEndAt: '2027-01-15T08:00:00Z' })).toBe('entryTestEndAt');
      expect(await field({ entryTestEndAt: '2027-02-14T17:00:00Z' })).toBe('entryTestEndAt');

      // Not asked for until applications open; then the change that opens them needs both.
      const none = { entryTestStartAt: undefined, entryTestEndAt: undefined };
      const id = (await create(none).expect(201)).body.data.id as string;
      expect((await patch(id, settings)).body.field).toBe('entryTestStartAt');
      const dates = {
        entryTestStartAt: '2027-01-25T08:00:00.000Z',
        entryTestEndAt: '2027-02-18T17:30:00.000Z',
      };
      const open = await patch(id, { ...settings, ...dates }).expect(200);
      expect(open.body.data).toMatchObject(dates);
      // Nor may they go while applications are open.
      expect((await patch(id, { entryTestEndAt: null })).body.field).toBe('entryTestEndAt');
      const late = await patch(id, { applicationEndAt: '2027-02-20T00:00:00Z' });
      expect(late.body.field).toBe('entryTestEndAt');
    });

    it('needs a track, which every applicant has to choose', async () => {
      const settings = { acceptingApplications: true, applicationFormId: formId };
      const none = await create({ ...settings, tracks: [] });
      expect(none.status).toBe(400);
      expect(none.body.field).toBe('tracks');

      const id = (await create({ tracks: [] }).expect(201)).body.data.id as string;
      expect((await patch(id, settings)).body.field).toBe('tracks');
      await patch(id, { ...settings, tracks: [trackId] }).expect(200);
      // Nor may the last one go while applications are open.
      expect((await patch(id, { tracks: [] })).body.field).toBe('tracks');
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

    it('closes applications once the closing day is over', async () => {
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
      // All of the closing day still counts.
      ctx.clock.set('2027-01-21T23:59:00Z');
      expect(await ctx.app.get(CohortsService).closeExpiredApplications()).toBe(0);
      ctx.clock.set('2027-01-22T00:00:00Z');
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

  describe('dates of different cohorts', () => {
    const next = { name: 'Cohort 8', startDate: '2027-09-02', endDate: '2028-02-01' };
    const window = (applicationStartAt: string, applicationEndAt: string) => ({
      acceptingApplications: true,
      applicationFormId: formId,
      applicationStartAt,
      applicationEndAt,
    });

    it('never lets two cohorts run on the same day', async () => {
      const first = (await create({ status: 'ACTIVE' }).expect(201)).body.data.id as string;
      const late = await create({ ...next, status: 'UPCOMING', startDate: '2027-09-01' });
      expect(late.status).toBe(400);
      expect(late.body.field).toBe('startDate');
      expect(late.body.message).toContain('"Cohort 7"');
      const early = { startDate: '2027-02-01', endDate: '2027-03-01' };
      expect((await create({ ...next, ...early, status: 'UPCOMING' })).body.field).toBe('endDate');

      const second = (await create({ ...next, status: 'UPCOMING' }).expect(201)).body.data
        .id as string;
      expect((await patch(first, { endDate: '2027-10-01' })).body.field).toBe('endDate');
      expect((await patch(second, { startDate: '2027-08-20' })).body.field).toBe('startDate');
      await patch(second, { description: 'Same dates' }).expect(200);

      // A draft is checked when it leaves draft.
      const draft = (await create({ name: 'Plan' }).expect(201)).body.data.id as string;
      expect((await patch(draft, { status: 'UPCOMING' })).body.field).toBe('startDate');

      // Ending a cohort early frees the days it will not use.
      await patch(first, { status: 'COMPLETED' }, superAdmin).expect(200);
      await patch(draft, { status: 'UPCOMING' }).expect(200);
    });

    it('takes applications for the next cohort while one runs, one cohort at a time', async () => {
      const running = (
        await create({ status: 'ACTIVE', ...window('2027-01-10', '2027-02-10') }).expect(201)
      ).body.data.id as string;
      const upcoming = { ...next, status: 'UPCOMING' };
      const clash = await create({ ...upcoming, ...window('2027-02-10', '2027-03-20') });
      expect(clash.status).toBe(400);
      expect(clash.body.field).toBe('applicationStartAt');

      const id = (await create({ ...upcoming, ...window('2027-04-01', '2027-06-01') }).expect(201))
        .body.data.id as string;
      const register = () =>
        api().post('/api/v1/auth/register-applicant').send({ email: 'next@example.com' });
      expect((await register().expect(200)).body.data.cohortId).toBe(running);

      // Between the two windows nobody can apply, though the first is still switched on.
      ctx.clock.set('2027-03-10T12:00:00+01:00');
      const between = await register();
      expect(between.status).toBe(400);
      expect(between.body.message).toContain('not opened yet');
      ctx.clock.set('2027-04-02T12:00:00+01:00');
      expect((await register().expect(200)).body.data.cohortId).toBe(id);
      expect((await stored(running)).status).toBe('ACTIVE');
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

      // Not without being asked: the running cohort is named and left alone.
      const refused = await patch(second, { status: 'ACTIVE' });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: 'ACTIVE_COHORT_EXISTS', field: 'status' });
      expect(refused.body.message).toContain('"Cohort 7"');
      const untouched = await api().get(`/api/v1/cohorts/${first}`).set(as(admin));
      expect(untouched.body.data).toMatchObject({ status: 'ACTIVE', acceptingApplications: true });
      const stillDraft = await api().get(`/api/v1/cohorts/${second}`).set(as(admin));
      expect(stillDraft.body.data.status).toBe('DRAFT');
      // false is not a confirmation, and the flag must be a boolean.
      expect((await patch(second, { status: 'ACTIVE', completeActiveCohort: false })).status).toBe(
        409,
      );
      expect((await patch(second, { status: 'ACTIVE', completeActiveCohort: 'yes' })).status).toBe(
        400,
      );

      const activated = await patch(
        second,
        { status: 'ACTIVE', completeActiveCohort: true },
        superAdmin,
      ).expect(200);
      expect(activated.body.data.status).toBe('ACTIVE');
      const earlier = await api().get(`/api/v1/cohorts/${first}`).set(as(admin));
      expect(earlier.body.data).toMatchObject({
        status: 'COMPLETED',
        acceptingApplications: false,
      });

      // Creating one already active follows the same rule.
      const refusedCreate = await create({ name: 'Cohort 9', status: 'ACTIVE' });
      expect(refusedCreate.status).toBe(409);
      expect(refusedCreate.body.code).toBe('ACTIVE_COHORT_EXISTS');
      expect(refusedCreate.body.message).toContain('"Cohort 8"');
      expect(await ctx.prisma.cohort.count({ where: { name: 'Cohort 9' } })).toBe(0);
      await create(
        { name: 'Cohort 9', status: 'ACTIVE', completeActiveCohort: true },
        superAdmin,
      ).expect(201);
      expect(await ctx.prisma.cohort.count({ where: { status: CohortStatus.ACTIVE } })).toBe(1);
    });

    it('needs no confirmation when no other cohort is active', async () => {
      const id = (await create().expect(201)).body.data.id as string;
      await patch(id, { status: 'ACTIVE' }).expect(200);
      // Saving an already active cohort again is not an activation.
      await patch(id, { status: 'ACTIVE', name: 'Cohort 7b' }).expect(200);
      // The flag with nothing to complete is harmless.
      const other = (await create({ name: 'Cohort 8' }).expect(201)).body.data.id as string;
      await patch(id, { status: 'COMPLETED' }, superAdmin).expect(200);
      await patch(other, { status: 'ACTIVE', completeActiveCohort: true }).expect(200);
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

  describe('ending an active cohort', () => {
    const REFUSAL =
      '"Cohort 7" runs until 1 September 2027. Only a super admin can end a cohort before its end date.';
    const END_DAY = '2027-09-01T09:00:00+01:00';
    /** Sessions expire, so a test that moves the clock signs its people in again. */
    const signInAgain = async () => {
      admin = await createUser(ctx, Role.ADMIN);
    };
    let running: string;

    beforeEach(async () => {
      running = (
        await create({
          status: 'ACTIVE',
          acceptingApplications: true,
          applicationFormId: formId,
        }).expect(201)
      ).body.data.id as string;
    });

    it('refuses an admin before the end date, and says why and who can', async () => {
      const refused = await patch(running, { status: 'COMPLETED' });
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'FORBIDDEN', message: REFUSAL });
      expect(await stored(running)).toMatchObject({
        status: 'ACTIVE',
        acceptingApplications: true,
      });
    });

    it('lets a super admin end it at any time', async () => {
      const done = await patch(running, { status: 'COMPLETED' }, superAdmin).expect(200);
      expect(done.body.data).toMatchObject({ status: 'COMPLETED', acceptingApplications: false });
    });

    it('lets an admin complete it from the end date on', async () => {
      ctx.clock.set('2027-08-31T12:00:00+01:00');
      await signInAgain();
      expect((await patch(running, { status: 'COMPLETED' })).status).toBe(403);
      ctx.clock.set(END_DAY);
      await signInAgain();
      await patch(running, { status: 'COMPLETED' }).expect(200);
    });

    it('closes the ways round it: another status, or an earlier end date', async () => {
      for (const status of ['DRAFT', 'UPCOMING']) {
        expect((await patch(running, { status })).status).toBe(403);
      }
      // 20 January is today here. Sent alone or with the completion, it is refused.
      const today = { startDate: '2027-01-04', endDate: '2027-01-20' };
      expect((await patch(running, today)).status).toBe(403);
      expect((await patch(running, { ...today, status: 'COMPLETED' })).status).toBe(403);
      // Nor can it be shortened to end sooner.
      expect((await patch(running, { endDate: '2027-08-31' })).status).toBe(403);
      expect((await stored(running)).endDate.toISOString()).toBe('2027-09-01T00:00:00.000Z');

      // Anything that keeps it running is still an admin's to change.
      await patch(running, { name: 'Cohort 7b', endDate: '2027-10-01' }).expect(200);
      await patch(running, { status: 'ACTIVE', acceptingApplications: false }).expect(200);
      await patch(running, today, superAdmin).expect(200);
    });

    it('holds when another cohort is made active in its place', async () => {
      const next = (await create({ name: 'Cohort 8' }).expect(201)).body.data.id as string;
      const activate = { status: 'ACTIVE', completeActiveCohort: true };

      // Unconfirmed, it is still the confirmation error, without inviting what would be refused.
      const unconfirmed = await patch(next, { status: 'ACTIVE' });
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.body.message).toContain(REFUSAL);
      expect(unconfirmed.body.message).not.toContain('Confirm to continue.');
      const invited = await patch(next, { status: 'ACTIVE' }, superAdmin);
      expect(invited.status).toBe(409);
      expect(invited.body.message).toContain('Confirm to continue.');

      const refused = await patch(next, activate);
      expect(refused.status).toBe(403);
      expect(refused.body.message).toBe(REFUSAL);
      const refusedCreate = await create({ name: 'Cohort 9', ...activate });
      expect(refusedCreate.status).toBe(403);
      expect(refusedCreate.body.message).toBe(REFUSAL);
      expect(await ctx.prisma.cohort.count({ where: { name: 'Cohort 9' } })).toBe(0);
      expect((await stored(running)).status).toBe('ACTIVE');
      expect((await stored(next)).status).toBe('DRAFT');

      await patch(next, activate, superAdmin).expect(200);
      expect((await stored(running)).status).toBe('COMPLETED');
      await create({ name: 'Cohort 9', ...activate }, superAdmin).expect(201);
      expect((await stored(next)).status).toBe('COMPLETED');
    });

    it('lets an admin start the next one once the running one has reached its end date', async () => {
      ctx.clock.set(END_DAY);
      await signInAgain();
      const dates = { startDate: '2027-09-06', endDate: '2028-03-01' };
      const next = (await create({ name: 'Cohort 8', ...dates }).expect(201)).body.data
        .id as string;
      await patch(next, { status: 'ACTIVE', completeActiveCohort: true }).expect(200);
      expect((await stored(running)).status).toBe('COMPLETED');

      // On create too.
      ctx.clock.set('2028-03-01T09:00:00+01:00');
      await signInAgain();
      await create({
        name: 'Cohort 9',
        startDate: '2028-03-06',
        endDate: '2028-09-01',
        status: 'ACTIVE',
        completeActiveCohort: true,
      }).expect(201);
      expect((await stored(next)).status).toBe('COMPLETED');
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

    it('shows a tutor only the students of the tracks they teach', async () => {
      const id = (await create({ tracks: [trackId, otherTrackId] }).expect(201)).body.data
        .id as string;
      const place = async (email: string, track: string) => {
        const user = await insertUser(ctx, Role.STUDENT, { email });
        await ctx.prisma.student.update({
          where: { userId: user.id },
          data: { cohortId: id, trackId: track, status: StudentStatus.ENROLLED },
        });
      };
      await place('mine@example.com', trackId);
      await place('theirs@example.com', otherTrackId);

      const teacher = await tutorOn(trackId);
      const seen = await api().get(`/api/v1/cohorts/${id}/students`).set(as(teacher)).expect(200);
      expect(seen.body.pagination.total).toBe(1);
      expect(seen.body.data.map((s: { user: { email: string } }) => s.user.email)).toEqual([
        'mine@example.com',
      ]);
      const searched = await api()
        .get(`/api/v1/cohorts/${id}/students?search=theirs`)
        .set(as(teacher))
        .expect(200);
      expect(searched.body.pagination.total).toBe(0);
      const all = await api().get(`/api/v1/cohorts/${id}/students`).set(as(admin)).expect(200);
      expect(all.body.pagination.total).toBe(2);
    });
  });
});
