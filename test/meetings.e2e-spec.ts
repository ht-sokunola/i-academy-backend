import request from 'supertest';
import { CohortStatus, Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import { MeetingMailer } from '../src/modules/meetings/meeting-mailer.service';
import { MeetingAttendance } from '../src/modules/meetings/meeting-attendance.service';
import {
  auth,
  createTestApp,
  createUser,
  FakeMeetingProviders,
  lastEmailTo,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

describe('Meetings', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;
  let tutor: TestUser;
  let ada: TestUser;
  let bola: TestUser;
  let cyber: string;
  let cloud: string;
  let cohortId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await mailed();
    await ctx.app.close();
  });

  /** Meeting emails are queued after the request answers; this waits for them. */
  const mailed = () => ctx.app.get(MeetingMailer).idle();
  const emailsTo = async (email: string) =>
    (
      await ctx.prisma.emailOutbox.findMany({ where: { toEmail: email }, orderBy: { id: 'asc' } })
    ).map((row) => row.templateKey);

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const zoom = { account_id: 'acc', client_id: 'cid', client_secret: 'zoom-secret' };
  const meet = {
    client_email: 'svc@project.iam.gserviceaccount.com',
    private_key: 'meet-secret',
    organizer_email: 'classes@example.com',
  };
  const choose = (body: Record<string, unknown>, user = superAdmin) =>
    api().put('/api/v1/meetings/provider').set(as(user)).send(body);
  // The test clock stands at 2027-01-20 12:00 +01:00.
  const body = (overrides: Record<string, unknown> = {}) => ({
    title: 'Week 3 class',
    description: 'Threat modelling',
    meeting_type: 'scheduled',
    start_time: '2027-01-21T09:00:00.000Z',
    end_time: '2027-01-21T10:00:00.000Z',
    join_before_host: false,
    jbh_time: 0,
    timezone: 'Africa/Lagos',
    cohort_id: cohortId,
    track_id: cyber,
    organizer_name: 'ignored',
    attendees: [],
    is_recording_enabled: true,
    ...overrides,
  });
  const create = async (user: TestUser, overrides: Record<string, unknown> = {}) =>
    (await api().post('/api/v1/meetings').set(as(user)).send(body(overrides)).expect(201)).body
      .data as { id: string; join_url: string; provider: string; participant_count: number };

  beforeEach(async () => {
    await mailed();
    await resetState(ctx);
    ctx.clock.set('2027-01-20T12:00:00+01:00');
    ctx.meetings.reset();
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
    tutor = await createUser(ctx, Role.TUTOR);
    ada = await createUser(ctx, Role.STUDENT);
    bola = await createUser(ctx, Role.STUDENT);
    const track = async (name: string) =>
      (
        await ctx.prisma.track.create({
          data: { name, description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
        })
      ).id;
    cyber = await track('Cybersecurity');
    cloud = await track('Cloud');
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-01-04'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: [{ trackId: cyber }, { trackId: cloud }] },
        },
      })
    ).id;
    await ctx.prisma.student.update({
      where: { userId: ada.id },
      data: { cohortId, trackId: cyber, status: StudentStatus.ENROLLED },
    });
    await ctx.prisma.student.update({
      where: { userId: bola.id },
      data: { cohortId, trackId: cloud, status: StudentStatus.ENROLLED },
    });
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber } } },
    });
  });

  describe('provider setup', () => {
    it('is changed by the super admin only, checks credentials first, and never returns secrets', async () => {
      await api().get('/api/v1/meetings/provider').set(as(tutor)).expect(403);
      const empty = await api().get('/api/v1/meetings/provider').set(as(admin)).expect(200);
      expect(empty.body.data.provider).toBe('none');
      expect(empty.body.data.providers.zoom).toMatchObject({ configured: false, label: 'Zoom' });

      // An admin can see the setup but not change or test it.
      await choose({ provider: 'zoom', zoom }, admin).expect(403);
      await api().post('/api/v1/meetings/provider/test').set(as(admin)).expect(403);

      // Choosing a provider with nothing saved for it asks for its credentials.
      const missing = await choose({ provider: 'google_meet' }).expect(400);
      expect(missing.body).toMatchObject({ code: 'VALIDATION_FAILED', field: 'google_meet' });
      await choose({ provider: 'teams' }).expect(400);

      const refused = await choose({
        provider: 'zoom',
        zoom: { ...zoom, client_secret: FakeMeetingProviders.BAD_SECRET },
      }).expect(422);
      expect(refused.body.code).toBe('MEETING_PROVIDER_FAILED');
      expect((await api().get('/api/v1/meetings/provider').set(as(admin))).body.data.provider).toBe(
        'none',
      );

      const saved = await choose({ provider: 'zoom', zoom }).expect(200);
      expect(saved.body.data.provider).toBe('zoom');
      expect(saved.body.data.providers.zoom).toMatchObject({
        configured: true,
        account_id: 'acc',
        client_id: 'cid',
      });
      expect(JSON.stringify(saved.body)).not.toContain('zoom-secret');
      const row = await ctx.prisma.meetingProviderSetting.findUniqueOrThrow({ where: { id: 1 } });
      expect(row.zoom).not.toContain('zoom-secret');

      // Switching keeps the other provider's credentials, so switching back needs nothing.
      await choose({ provider: 'google_meet', google_meet: meet }).expect(200);
      const back = await choose({ provider: 'zoom' }).expect(200);
      expect(back.body.data).toMatchObject({ provider: 'zoom' });
      expect(back.body.data.providers.google_meet.configured).toBe(true);
      const test = await api()
        .post('/api/v1/meetings/provider/test')
        .set(as(superAdmin))
        .expect(200);
      expect(test.body.data).toEqual({ provider: 'zoom', ok: true });
    });
  });

  describe('scheduling', () => {
    it('needs a provider, then creates the call there and invites the track’s students', async () => {
      const none = await api().post('/api/v1/meetings').set(as(admin)).send(body()).expect(422);
      expect(none.body.code).toBe('MEETING_PROVIDER_NOT_SET');
      // Only the super admin can change it, so the message must not send people to an admin.
      expect(none.body.message).toContain('The super admin can choose');
      expect(none.body.message).not.toMatch(/an admin/i);

      await choose({
        provider: 'google_meet',
        google_meet: {
          client_email: 'svc@project.iam.gserviceaccount.com',
          private_key: 'key',
          organizer_email: 'classes@example.com',
        },
      }).expect(200);
      const meeting = await create(admin, { attendees: ['guest@example.com', 'not-an-email'] });
      expect(meeting).toMatchObject({
        provider: 'google_meet',
        join_url: 'https://meet.example/google_meet-1',
        // The organiser, Ada (the only cyber student) and the guest.
        participant_count: 3,
      });
      expect(ctx.meetings.created[0]).toMatchObject({
        provider: 'google_meet',
        call: { title: 'Week 3 class', timezone: 'Africa/Lagos', record: true },
      });

      const bad = (overrides: Record<string, unknown>) =>
        api().post('/api/v1/meetings').set(as(admin)).send(body(overrides)).expect(400);
      expect((await bad({ end_time: '2027-01-21T08:00:00.000Z' })).body.field).toBe('end_time');
      expect(
        (
          await bad({
            start_time: '2027-01-19T09:00:00.000Z',
            end_time: '2027-01-19T10:00:00.000Z',
          })
        ).body.field,
      ).toBe('start_time');
      expect((await bad({ timezone: 'Mars/Olympus' })).body.field).toBe('timezone');
      expect((await bad({ cohort_id: '', track_id: cyber })).body.field).toBe('cohort_id');
      expect(ctx.meetings.created).toHaveLength(1);
    });

    it('lets tutors call only in tracks they teach, and students see only their own', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      await api().post('/api/v1/meetings').set(as(ada)).send(body()).expect(403);
      await api()
        .post('/api/v1/meetings')
        .set(as(tutor))
        .send(body({ track_id: cloud }))
        .expect(403);
      const cyberClass = await create(tutor);
      const cloudClass = await create(admin, { track_id: cloud, title: 'Cloud class' });

      const seen = async (user: TestUser, path = '') =>
        (
          (await api().get(`/api/v1/meetings${path}`).set(as(user)).expect(200)).body.data as {
            meetings: { id: string; host_url: string | null; participants: unknown[] }[];
            total: number;
          }
        ).meetings;
      expect((await seen(admin)).map((m) => m.id).sort()).toEqual(
        [cyberClass.id, cloudClass.id].sort(),
      );
      expect((await seen(tutor)).map((m) => m.id)).toEqual([cyberClass.id]);
      const adas = await seen(ada, '/upcoming');
      expect(adas.map((m) => m.id)).toEqual([cyberClass.id]);
      // A student gets the join link but not the host link or the invite list.
      expect(adas[0]).toMatchObject({ host_url: null, participants: [] });
      expect((await seen(bola, '/me')).map((m) => m.id)).toEqual([cloudClass.id]);
      await api().get(`/api/v1/meetings/${cloudClass.id}`).set(as(ada)).expect(404);

      const mine = await api().get(`/api/v1/meetings/${cyberClass.id}`).set(as(tutor)).expect(200);
      expect(mine.body.data).toMatchObject({
        status: 'scheduled',
        duration_minutes: 60,
        host_url: 'https://meet.example/zoom-1/host',
      });
      ctx.clock.advance(22.5 * 60 * 60_000);
      const live = await api().get(`/api/v1/meetings/${cyberClass.id}`).set(as(tutor)).expect(200);
      expect(live.body.data.status).toBe('in_progress');
    });

    it('starts one now, and lists it with its cohort’s meetings', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const now = body({
        start_time: '2027-01-20T11:00:00.000Z',
        end_time: '2027-01-20T12:00:00.000Z',
      });
      const started = await api()
        .post('/api/v1/meetings/adhoc')
        .set(as(admin))
        .send(now)
        .expect(201);
      const listed = await api()
        .get(`/api/v1/meetings/cohort/${cohortId}`)
        .set(as(admin))
        .expect(200);
      expect(listed.body.data.meetings).toMatchObject([{ id: started.body.data.id }]);
    });

    it('cancels on the provider, once, and only for its organiser or an admin', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(admin);
      await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(tutor)).expect(403);
      const cancelled = await api()
        .delete(`/api/v1/meetings/${meeting.id}`)
        .set(as(admin))
        .expect(200);
      expect(cancelled.body.data.status).toBe('cancelled');
      await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(admin)).expect(200);
      expect(ctx.meetings.cancelled).toEqual(['zoom-1']);
      const renamed = await api()
        .put(`/api/v1/meetings/${meeting.id}`)
        .set(as(admin))
        .send({ title: 'New name' })
        .expect(422);
      expect(renamed.body.code).toBe('MEETING_CANCELLED');
    });
  });

  describe('participants and attendance', () => {
    it('marks attendance by hand or from times, under the rules in force', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(admin);
      const base = `/api/v1/meetings/${meeting.id}`;

      await api()
        .post(`${base}/participants`)
        .set(as(admin))
        .send({ email: bola.email })
        .expect(201);
      await api()
        .post(`${base}/participants`)
        .set(as(admin))
        .send({ email: bola.email })
        .expect(409);
      const people = await api().get(`${base}/participants`).set(as(admin)).expect(200);
      expect(people.body.data).toHaveLength(3);
      await api().delete(`${base}/participants/${admin.email}`).set(as(admin)).expect(400);
      await api().post(`${base}/participants`).set(as(admin)).send({ email: 'guest@example.com' });
      const without = await api()
        .delete(`${base}/participants/guest@example.com`)
        .set(as(admin))
        .expect(200);
      expect(without.body.data.participant_count).toBe(3);

      const mark = (email: string, query: string) =>
        api()
          .put(`${base}/attendance/${encodeURIComponent(email)}?${query}`)
          .set(as(admin));
      expect((await mark(ada.email, 'attended=true').expect(200)).body.data).toMatchObject({
        attended: true,
        attendance_status: 'present',
      });
      // Ten minutes of an hour: under the default 50% rule.
      const short = await mark(
        bola.email,
        'joined_at=2027-01-21T09:00:00.000Z&left_at=2027-01-21T09:10:00.000Z',
      ).expect(200);
      expect(short.body.data).toMatchObject({ attended: false, duration_minutes: 10 });

      const summary = await api().get(`${base}/attendance/summary`).set(as(admin)).expect(200);
      expect(summary.body.data).toMatchObject({
        total_invited: 2,
        total_attended: 1,
        absent_count: 1,
      });

      // Relax the rule for this meeting only, then re-judge.
      await api()
        .put(`/api/v1/meetings/attendance-settings/${meeting.id}`)
        .set(as(admin))
        .send({ min_attendance_percentage: 10 })
        .expect(200);
      const again = await api()
        .post(`/api/v1/meetings/attendance-recompute/${meeting.id}`)
        .set(as(admin))
        .expect(200);
      expect(again.body.data).toMatchObject({ recomputed_count: 1, updated_participants: 1 });
      const attendance = await api().get(`${base}/attendance`).set(as(admin)).expect(200);
      expect(attendance.body.data).toMatchObject({ attended_count: 2, attendance_rate: 100 });

      const global = await api()
        .get('/api/v1/meetings/attendance-settings')
        .set(as(tutor))
        .expect(200);
      expect(global.body.data).toMatchObject({
        min_attendance_percentage: 50,
        course_min_attendance_percentage: 75,
        at_risk_min_marked_sessions: 3,
        at_risk_min_assessment_pass_percentage: 50,
        is_default: true,
      });
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(tutor))
        .send({ min_attendance_percentage: 5 })
        .expect(403);
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(admin))
        .send({ min_attendance_percentage: 5 })
        .expect(403);
      const changed = await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ min_attendance_percentage: 60 })
        .expect(200);
      expect(changed.body.data).toMatchObject({ min_attendance_percentage: 60 });

      // The course minimum is one figure for the academy: a meeting cannot carry its own, and
      // a meeting's rules always show the academy's.
      const perMeeting = await api()
        .put(`/api/v1/meetings/attendance-settings/${meeting.id}`)
        .set(as(admin))
        .send({ course_min_attendance_percentage: 10 });
      expect(perMeeting.status).toBe(400);
      expect(perMeeting.body.field).toBe('course_min_attendance_percentage');
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ course_min_attendance_percentage: 101 })
        .expect(400);
      const course = await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ course_min_attendance_percentage: 80 })
        .expect(200);
      // Saving one rule leaves the others as they were.
      expect(course.body.data).toMatchObject({
        course_min_attendance_percentage: 80,
        min_attendance_percentage: 60,
      });
      const forMeeting = await api()
        .get(`/api/v1/meetings/attendance-settings/${meeting.id}`)
        .set(as(admin))
        .expect(200);
      expect(forMeeting.body.data).toMatchObject({
        course_min_attendance_percentage: 80,
        min_attendance_percentage: 10,
        is_override: true,
      });
      await api()
        .delete(`/api/v1/meetings/attendance-settings/${meeting.id}`)
        .set(as(admin))
        .expect(204);
    });

    it('pulls join and leave times from the provider and re-judges', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(admin, { attendees: ['Guest@Example.com'] });
      const base = `/api/v1/meetings/${meeting.id}`;
      const sync = (user = admin) => api().post(`${base}/attendance/sync`).set(as(user));
      await sync(tutor).expect(403);

      // Before it starts there is nothing to pull.
      const early = await sync().expect(422);
      expect(early.body.code).toBe('SERVICE_UNAVAILABLE');
      ctx.clock.set('2027-01-21T10:30:00.000Z');
      // The provider has no report yet.
      const none = await sync().expect(422);
      expect(none.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(none.body.message).toContain('no attendance');

      const at = (time: string) => new Date(`2027-01-21T${time}:00.000Z`);
      ctx.meetings.attendance.set('zoom-1', [
        // Ada dropped out and came back: first join to last leave.
        { email: ada.email.toUpperCase(), name: 'Ada', join: at('09:01'), leave: at('09:20') },
        { email: ada.email, name: 'Ada', join: at('09:25'), leave: at('09:58') },
        // The guest stayed five minutes of sixty.
        { email: 'guest@example.com', name: 'Guest', join: at('09:00'), leave: at('09:05') },
        // Not invited, and someone Zoom gave no email for.
        { email: 'stranger@example.com', name: 'Stranger', join: at('09:00'), leave: at('10:00') },
        { email: '', name: 'Phone caller', join: at('09:00'), leave: at('10:00') },
      ]);
      const done = await sync().expect(200);
      expect(done.body.data).toMatchObject({
        provider: 'zoom',
        synced_count: 2,
        unmatched_count: 2,
        recomputed_count: 2,
        updated_participants: 2,
      });
      const records = (await api().get(`${base}/attendance`).set(as(admin)).expect(200)).body.data
        .records as { email: string; attended: boolean; join_time: string; leave_time: string }[];
      expect(records.find((r) => r.email === ada.email)).toMatchObject({
        attended: true,
        join_time: '2027-01-21T09:01:00.000Z',
        leave_time: '2027-01-21T09:58:00.000Z',
      });
      expect(records.find((r) => r.email === 'guest@example.com')).toMatchObject({
        attended: false,
      });
    });

    it('says plainly that Google Meet attendance cannot be pulled', async () => {
      await choose({
        provider: 'google_meet',
        google_meet: {
          client_email: 'svc@project.iam.gserviceaccount.com',
          private_key: 'key',
          organizer_email: 'classes@example.com',
        },
      }).expect(200);
      const meeting = await create(admin);
      ctx.clock.set('2027-01-21T10:30:00.000Z');
      const sync = await api()
        .post(`/api/v1/meetings/${meeting.id}/attendance/sync`)
        .set(as(admin))
        .expect(422);
      expect(sync.body.code).toBe('SERVICE_UNAVAILABLE');
    });
  });

  describe('attendance overview', () => {
    const overview = (user: TestUser, query = '') =>
      api().get(`/api/v1/meetings/attendance/overview${query}`).set(as(user));
    const mark = (user: TestUser, id: string, email: string, attended: boolean) =>
      api()
        .put(`/api/v1/meetings/${id}/attendance/${encodeURIComponent(email)}?attended=${attended}`)
        .set(as(user))
        .expect(200);
    const titles = (response: { body: { data: { title: string }[] } }) =>
      response.body.data.map((row) => row.title).sort();
    const minMarkedSessions = (sessions: number) =>
      api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ at_risk_min_marked_sessions: sessions })
        .expect(200);

    it('lists nobody as below the minimum before enough of their sessions are marked', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const hold = async (title: string, start: string, end: string) => {
        const meeting = await create(admin, { title, start_time: start, end_time: end });
        await api()
          .post(`/api/v1/meetings/${meeting.id}/participants`)
          .set(as(admin))
          .send({ email: bola.email })
          .expect(201);
        return meeting;
      };
      const first = await hold('One', '2027-01-20T13:00:00.000Z', '2027-01-20T14:00:00.000Z');
      const second = await hold('Two', '2027-01-20T15:00:00.000Z', '2027-01-20T16:00:00.000Z');
      const third = await hold('Three', '2027-01-20T17:00:00.000Z', '2027-01-20T18:00:00.000Z');
      ctx.clock.set('2027-01-21T09:00:00.000Z');

      // Absent from the only marked session: 0%, and not yet anyone's business.
      await mark(admin, first.id, bola.email, false);
      const one = await overview(admin).expect(200);
      expect(one.body.at_risk).toEqual({
        threshold: 75,
        min_marked_sessions: 3,
        count: 0,
        students: [],
      });
      expect(one.body.stats).toMatchObject({ marked_count: 1, below_threshold_count: 0 });
      await mark(admin, second.id, bola.email, false);
      expect((await overview(admin).expect(200)).body.at_risk.count).toBe(0);

      // The third marked session is the default minimum.
      await mark(admin, third.id, bola.email, true);
      const three = await overview(admin).expect(200);
      expect(three.body.at_risk).toMatchObject({ min_marked_sessions: 3, count: 1 });
      expect(three.body.at_risk.students[0]).toMatchObject({
        user_id: bola.id,
        sessions_counted: 3,
        sessions_attended: 1,
        attendance_rate: 33,
      });
      // The at-risk list is the same check, so it names the same student.
      const atRisk = await api().get('/api/v1/students/at-risk').set(as(admin)).expect(200);
      expect(atRisk.body.data.map((row: { user: { id: string } }) => row.user.id)).toEqual([
        bola.id,
      ]);

      // A student who is no longer enrolled is on neither list.
      await ctx.prisma.student.update({
        where: { userId: bola.id },
        data: { status: StudentStatus.WITHDRAWN },
      });
      expect((await overview(admin).expect(200)).body.at_risk.count).toBe(0);
      expect(
        (await api().get('/api/v1/students/at-risk').set(as(admin)).expect(200)).body.data,
      ).toEqual([]);

      // It is an academy-wide rule: a meeting cannot carry its own.
      const perMeeting = await api()
        .put(`/api/v1/meetings/attendance-settings/${first.id}`)
        .set(as(admin))
        .send({ at_risk_min_marked_sessions: 1 });
      expect(perMeeting.status).toBe(400);
      expect(perMeeting.body.field).toBe('at_risk_min_marked_sessions');
      const perMeetingPass = await api()
        .put(`/api/v1/meetings/attendance-settings/${first.id}`)
        .set(as(admin))
        .send({ at_risk_min_assessment_pass_percentage: 10 });
      expect(perMeetingPass.body.field).toBe('at_risk_min_assessment_pass_percentage');
    });

    it('gives staff the figures, who is below the minimum, and the sessions in their scope', async () => {
      // These follow one or two sessions, so they judge attendance from the first mark.
      await minMarkedSessions(1);
      await choose({ provider: 'zoom', zoom }).expect(200);
      // The clock stands at 12:00 in Lagos on 20 January.
      const morning = await create(admin, {
        title: 'Cyber morning',
        start_time: '2027-01-20T13:00:00.000Z',
        end_time: '2027-01-20T14:00:00.000Z',
      });
      await api()
        .post(`/api/v1/meetings/${morning.id}/participants`)
        .set(as(admin))
        .send({ email: bola.email })
        .expect(201);
      const lab = await create(tutor, {
        title: 'Cyber lab',
        start_time: '2027-01-20T15:00:00.000Z',
        end_time: '2027-01-20T16:00:00.000Z',
      });
      const cloudClass = await create(admin, { title: 'Cloud class', track_id: cloud });
      const dropped = await create(admin, { title: 'Dropped' });
      await api().delete(`/api/v1/meetings/${dropped.id}`).set(as(admin)).expect(200);

      await overview(ada).expect(403);
      await overview(admin, '?state=sometime').expect(400);

      const before = await overview(admin).expect(200);
      expect(titles(before)).toEqual(['Cloud class', 'Cyber lab', 'Cyber morning']);
      expect(before.body.pagination).toMatchObject({ page: 1, total: 3 });
      expect(before.body.stats).toEqual({
        overall_attendance_rate: null,
        attended_count: 0,
        marked_count: 0,
        below_threshold_count: 0,
        sessions_today: 2,
        sessions_needing_entry: 0,
      });
      expect(before.body.at_risk).toEqual({
        threshold: 75,
        min_marked_sessions: 1,
        count: 0,
        students: [],
      });
      expect(before.body.cohorts).toEqual([{ id: cohortId, name: 'Cohort 7' }]);
      expect(before.body.data[0]).toMatchObject({
        title: 'Cloud class',
        state: 'scheduled',
        attendance_rate: null,
      });
      expect(titles(await overview(admin, '?period=today').expect(200))).toEqual([
        'Cyber lab',
        'Cyber morning',
      ]);

      // A day later all three are over. The lab is never marked.
      ctx.clock.set('2027-01-21T13:00:00+01:00');
      await mark(admin, morning.id, ada.email, true);
      await mark(admin, morning.id, bola.email, false);
      await mark(admin, cloudClass.id, bola.email, false);

      const after = await overview(admin).expect(200);
      expect(after.body.stats).toEqual({
        overall_attendance_rate: 33,
        attended_count: 1,
        marked_count: 3,
        below_threshold_count: 1,
        sessions_today: 1,
        sessions_needing_entry: 1,
      });
      // Bola missed both; Ada's unmarked lab does not count against her.
      expect(after.body.at_risk).toMatchObject({ threshold: 75, count: 1 });
      expect(after.body.at_risk.students).toEqual([
        expect.objectContaining({
          user_id: bola.id,
          email: bola.email,
          cohort_name: 'Cohort 7',
          sessions_counted: 2,
          sessions_attended: 0,
          attendance_rate: 0,
          last_attended_at: null,
        }),
      ]);
      const row = (title: string) =>
        (after.body.data as { title: string }[]).find((entry) => entry.title === title);
      expect(row('Cyber morning')).toMatchObject({
        id: morning.id,
        state: 'recorded',
        status: 'completed',
        cohort_name: 'Cohort 7',
        track_name: 'Cybersecurity',
        expected_count: 2,
        attended_count: 1,
        unmarked_count: 0,
        attendance_rate: 50,
        can_manage: true,
      });
      expect(row('Cyber lab')).toMatchObject({
        state: 'needs_entry',
        expected_count: 1,
        attended_count: 0,
        unmarked_count: 1,
      });

      expect(titles(await overview(admin, '?state=needs_entry').expect(200))).toEqual([
        'Cyber lab',
      ]);
      expect(titles(await overview(admin, '?state=recorded').expect(200))).toEqual([
        'Cloud class',
        'Cyber morning',
      ]);
      expect(titles(await overview(admin, '?period=today').expect(200))).toEqual(['Cloud class']);
      expect(titles(await overview(admin, '?search=lab').expect(200))).toEqual(['Cyber lab']);
      const paged = await overview(admin, '?limit=1&page=2').expect(200);
      expect(paged.body.data).toHaveLength(1);
      expect(paged.body.pagination).toMatchObject({ page: 2, limit: 1, total: 3, totalPages: 3 });

      // The tutor teaches cybersecurity: the cloud class and its marks are out of their sight.
      const own = await overview(tutor).expect(200);
      expect(titles(own)).toEqual(['Cyber lab', 'Cyber morning']);
      expect(own.body.stats).toMatchObject({
        overall_attendance_rate: 50,
        marked_count: 2,
        below_threshold_count: 1,
        sessions_today: 0,
        sessions_needing_entry: 1,
      });
      expect(own.body.at_risk.students[0]).toMatchObject({ user_id: bola.id, sessions_counted: 1 });
      const mine = (title: string) =>
        (own.body.data as { title: string; can_manage: boolean }[]).find(
          (entry) => entry.title === title,
        );
      expect(mine('Cyber lab')?.can_manage).toBe(true);
      expect(mine('Cyber morning')?.can_manage).toBe(false);

      // Once Ada is marked present in the lab, she has a last attended date and stays clear.
      await mark(tutor, lab.id, ada.email, true);
      const marked = await overview(admin).expect(200);
      expect(marked.body.stats).toMatchObject({
        overall_attendance_rate: 50,
        sessions_needing_entry: 0,
        below_threshold_count: 1,
      });

      // How much of one session someone must stay for is a different rule: changing it moves
      // nobody on or off the list.
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ min_attendance_percentage: 0 })
        .expect(200);
      const unmoved = await overview(admin).expect(200);
      expect(unmoved.body.at_risk).toMatchObject({ threshold: 75, count: 1 });

      // Ada at one of her two sessions is 50%: under the course minimum of 75%.
      await mark(tutor, lab.id, ada.email, false);
      const slipped = await overview(admin).expect(200);
      expect(slipped.body.stats.below_threshold_count).toBe(2);
      expect(slipped.body.at_risk).toMatchObject({ threshold: 75, count: 2 });
      expect(
        slipped.body.at_risk.students.map(
          (student: { user_id: string; attendance_rate: number }) => [
            student.user_id,
            student.attendance_rate,
          ],
        ),
      ).toEqual([
        [bola.id, 0],
        [ada.id, 50],
      ]);

      // The course minimum comes from the global rules, and only the super admin changes it.
      for (const user of [admin, tutor]) {
        await api()
          .put('/api/v1/meetings/attendance-settings')
          .set(as(user))
          .send({ course_min_attendance_percentage: 0 })
          .expect(403);
      }
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ course_min_attendance_percentage: 50 })
        .expect(200);
      // Exactly at the minimum is not below it.
      const eased = await overview(admin).expect(200);
      expect(eased.body.at_risk).toMatchObject({ threshold: 50, count: 1 });
      expect(eased.body.at_risk.students[0].user_id).toBe(bola.id);

      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ course_min_attendance_percentage: 0 })
        .expect(200);
      const relaxed = await overview(admin).expect(200);
      expect(relaxed.body.at_risk).toEqual({
        threshold: 0,
        min_marked_sessions: 1,
        count: 0,
        students: [],
      });
      expect(relaxed.body.stats.below_threshold_count).toBe(0);
    });

    it('shows a student their own mark on a meeting, and nobody else’s', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(admin, {
        start_time: '2027-01-20T13:00:00.000Z',
        end_time: '2027-01-20T14:00:00.000Z',
      });
      await api()
        .post(`/api/v1/meetings/${meeting.id}/participants`)
        .set(as(admin))
        .send({ email: bola.email })
        .expect(201);
      const seenBy = async (user: TestUser) =>
        (await api().get(`/api/v1/meetings/${meeting.id}`).set(as(user)).expect(200)).body.data as {
          my_attendance: Record<string, unknown> | null;
          participants: unknown[];
        };

      // Before anyone is marked.
      expect((await seenBy(ada)).my_attendance).toEqual({
        status: 'unmarked',
        attended: null,
        join_time: null,
        leave_time: null,
      });

      ctx.clock.set('2027-01-21T13:00:00+01:00');
      await api()
        .put(
          `/api/v1/meetings/${meeting.id}/attendance/${encodeURIComponent(ada.email)}` +
            '?joined_at=2027-01-20T13:00:00.000Z&left_at=2027-01-20T13:55:00.000Z',
        )
        .set(as(admin))
        .expect(200);
      await mark(admin, meeting.id, bola.email, false);

      const forAda = await seenBy(ada);
      expect(forAda.my_attendance).toEqual({
        status: 'present',
        attended: true,
        join_time: '2027-01-20T13:00:00.000Z',
        leave_time: '2027-01-20T13:55:00.000Z',
      });
      // Her own mark is all she gets: no list of who else came, and nothing of Bola's.
      expect(forAda.participants).toEqual([]);
      expect(JSON.stringify(forAda)).not.toContain(bola.email);
      const forBola = await seenBy(bola);
      expect(forBola.my_attendance).toMatchObject({ status: 'absent', attended: false });
      expect(JSON.stringify(forBola)).not.toContain(ada.email);

      // The same on the lists a student reads.
      const listed = await api().get('/api/v1/meetings/me').set(as(ada)).expect(200);
      expect(listed.body.data.meetings[0].my_attendance).toMatchObject({ status: 'present' });
      expect(listed.body.data.meetings[0].participants).toEqual([]);

      // Staff read attendance from the register, not from here.
      expect((await seenBy(admin)).my_attendance).toBeNull();
      expect((await seenBy(tutor)).my_attendance).toBeNull();

      // The shared count other modules read agrees with the overview.
      const shared = ctx.app.get(MeetingAttendance);
      expect(await shared.totals([ada.id, bola.id])).toEqual({ attended: 1, marked: 2 });
      expect(Object.fromEntries(await shared.perUser([ada.id, bola.id]))).toEqual({
        [ada.id]: { attended: 1, marked: 1 },
        [bola.id]: { attended: 0, marked: 1 },
      });
      const figures = await overview(admin).expect(200);
      expect(figures.body.stats).toMatchObject({ attended_count: 1, marked_count: 2 });
    });

    it('narrows the figures to one cohort', async () => {
      // These follow one or two sessions, so they judge attendance from the first mark.
      await minMarkedSessions(1);
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(admin);
      ctx.clock.set('2027-01-22T12:00:00+01:00');
      await mark(admin, meeting.id, ada.email, false);

      const other = '00000000-0000-4000-8000-000000000001';
      const elsewhere = await overview(admin, `?cohort_id=${other}`).expect(200);
      expect(elsewhere.body.data).toEqual([]);
      expect(elsewhere.body.stats).toMatchObject({ marked_count: 0, below_threshold_count: 0 });
      expect(elsewhere.body.cohorts).toEqual([]);

      const here = await overview(admin, `?cohort_id=${cohortId}`).expect(200);
      expect(here.body.stats).toMatchObject({ overall_attendance_rate: 0, marked_count: 1 });
      expect(here.body.at_risk.students[0]).toMatchObject({
        user_id: ada.id,
        last_attended_at: null,
      });
      await mark(admin, meeting.id, ada.email, true);
      expect((await overview(admin).expect(200)).body.at_risk.count).toBe(0);
    });
  });

  describe('rescheduling', () => {
    const move = (id: string, user: TestUser, changes: Record<string, unknown>) =>
      api().put(`/api/v1/meetings/${id}`).set(as(user)).send(changes);
    const later = { start_time: '2027-01-22T14:00:00.000Z', end_time: '2027-01-22T15:30:00.000Z' };

    it('moves the call on the provider it was made on, and saves nothing if that refuses', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(tutor);
      // The active provider changes; the meeting still belongs to Zoom.
      await choose({ provider: 'google_meet', google_meet: meet }).expect(200);

      await move(meeting.id, ada, later).expect(403);
      const bad = async (changes: Record<string, unknown>) =>
        (await move(meeting.id, tutor, changes).expect(400)).body.field as string;
      expect(await bad({ ...later, end_time: '2027-01-22T13:00:00.000Z' })).toBe('end_time');
      expect(await bad({ start_time: '2027-01-19T09:00:00.000Z' })).toBe('start_time');
      expect(await bad({ timezone: 'Mars/Olympus' })).toBe('timezone');
      expect(await bad({ start_time: 'tomorrow' })).toBe('start_time');

      ctx.meetings.refuseUpdates = true;
      const refused = await move(meeting.id, tutor, { ...later, title: 'Renamed' }).expect(422);
      expect(refused.body.code).toBe('MEETING_PROVIDER_FAILED');
      const unchanged = await api().get(`/api/v1/meetings/${meeting.id}`).set(as(tutor));
      expect(unchanged.body.data).toMatchObject({
        title: 'Week 3 class',
        start_time: '2027-01-21T09:00:00.000Z',
      });
      expect(ctx.meetings.updated).toHaveLength(0);

      ctx.meetings.refuseUpdates = false;
      const moved = await move(meeting.id, tutor, { ...later, timezone: 'Europe/London' });
      expect(moved.status).toBe(200);
      expect(moved.body.data).toMatchObject({
        ...later,
        timezone: 'Europe/London',
        duration_minutes: 90,
        join_url: 'https://meet.example/zoom-1',
      });
      expect(ctx.meetings.updated).toEqual([
        {
          id: 'zoom-1',
          time: {
            start: new Date(later.start_time),
            end: new Date(later.end_time),
            timezone: 'Europe/London',
          },
        },
      ]);

      // A new start alone keeps the length; a rename alone does not touch the provider.
      const shifted = await move(meeting.id, admin, { start_time: '2027-01-23T08:00:00.000Z' });
      expect(shifted.body.data.end_time).toBe('2027-01-23T09:30:00.000Z');
      await move(meeting.id, admin, { title: 'Week 3 class (moved)' }).expect(200);
      expect(ctx.meetings.updated).toHaveLength(2);
    });

    it('refuses a cancelled meeting and one that has started', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const started = await create(admin);
      const cancelled = await create(admin, { title: 'Dropped' });
      await api().delete(`/api/v1/meetings/${cancelled.id}`).set(as(admin)).expect(200);
      const gone = await move(cancelled.id, admin, later).expect(422);
      expect(gone.body.code).toBe('MEETING_CANCELLED');

      ctx.clock.set('2027-01-21T09:30:00.000Z');
      const late = await move(started.id, admin, later).expect(400);
      expect(late.body.field).toBe('start_time');
      expect(ctx.meetings.updated).toHaveLength(0);
    });
  });

  describe('emails', () => {
    it('tells participants, in the meeting’s time zone, but never whoever did it', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(tutor, { attendees: ['guest@example.com'] });
      await mailed();
      expect(await emailsTo(tutor.email)).toEqual([]);
      expect(await emailsTo('guest@example.com')).toEqual(['meeting-scheduled']);
      const invite = await lastEmailTo(ctx, ada.email);
      expect(invite).toMatchObject({
        templateKey: 'meeting-scheduled',
        subject: 'Meeting invitation: Week 3 class',
      });
      expect(invite?.payload.data).toMatchObject({
        MeetingTitle: 'Week 3 class',
        // 09:00 UTC is 10:00 in Lagos.
        MeetingTime: 'Thursday 21 January 2027, 10:00 to 11:00',
        Timezone: 'Africa/Lagos (GMT+1)',
        JoinUrl: 'https://meet.example/zoom-1',
        Name: 'Kemi Adebayo',
      });

      // An admin moves the tutor's meeting: the tutor hears, the admin does not.
      await api()
        .put(`/api/v1/meetings/${meeting.id}`)
        .set(as(admin))
        .send({ start_time: '2027-01-22T14:00:00.000Z' })
        .expect(200);
      await mailed();
      expect(await emailsTo(admin.email)).toEqual([]);
      expect(await emailsTo(tutor.email)).toEqual(['meeting-rescheduled']);
      expect((await lastEmailTo(ctx, ada.email))?.payload.data).toMatchObject({
        MeetingTime: 'Friday 22 January 2027, 15:00 to 16:00',
        PreviousTime: 'Thursday 21 January 2027, 10:00 to 11:00',
        JoinUrl: 'https://meet.example/zoom-1',
      });

      // A rename is not news.
      await api()
        .put(`/api/v1/meetings/${meeting.id}`)
        .set(as(tutor))
        .send({ title: 'Week 3 class' })
        .expect(200);
      const cancelled = await api()
        .delete(`/api/v1/meetings/${meeting.id}?reason=${encodeURIComponent('Public holiday')}`)
        .set(as(tutor))
        .expect(200);
      expect(cancelled.body.data.cancellation_reason).toBe('Public holiday');
      // Cancelling again sends nothing more.
      await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(tutor)).expect(200);
      await mailed();
      expect(await emailsTo(tutor.email)).toEqual(['meeting-rescheduled']);
      expect(await emailsTo(ada.email)).toEqual([
        'meeting-scheduled',
        'meeting-rescheduled',
        'meeting-cancelled',
      ]);
      const notice = await lastEmailTo(ctx, ada.email);
      expect(notice?.subject).toBe('Meeting cancelled: Week 3 class');
      expect(notice?.payload.data).toMatchObject({ Reason: 'Public holiday' });
    });

    it('does not fail the request when the emails cannot be queued', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const enqueue = jest.spyOn(ctx.outbox, 'enqueue').mockRejectedValue(new Error('outbox down'));
      try {
        const meeting = await create(admin);
        await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(admin)).expect(200);
        await mailed();
        expect(enqueue).toHaveBeenCalled();
        expect(await emailsTo(ada.email)).toEqual([]);
      } finally {
        enqueue.mockRestore();
      }
    });
  });
});
