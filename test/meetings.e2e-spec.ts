import request from 'supertest';
import { CohortStatus, Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import { MeetingMailer } from '../src/modules/meetings/meeting-mailer.service';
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
  const teams = {
    tenant_id: 'tenant',
    client_id: 'cid',
    client_secret: 'teams-secret',
    organizer_user_id: 'organiser',
  };
  const choose = (body: Record<string, unknown>, user = admin) =>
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
    it('is for admins, checks credentials before saving, and never returns secrets', async () => {
      await api().get('/api/v1/meetings/provider').set(as(tutor)).expect(403);
      const empty = await api().get('/api/v1/meetings/provider').set(as(admin)).expect(200);
      expect(empty.body.data.provider).toBe('none');
      expect(empty.body.data.providers.zoom).toMatchObject({ configured: false, label: 'Zoom' });

      // Choosing a provider with nothing saved for it asks for its credentials.
      const missing = await choose({ provider: 'teams' }).expect(400);
      expect(missing.body).toMatchObject({ code: 'VALIDATION_FAILED', field: 'teams' });
      await choose({ provider: 'skype' }).expect(400);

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
      await choose({ provider: 'teams', teams }).expect(200);
      const back = await choose({ provider: 'zoom' }).expect(200);
      expect(back.body.data).toMatchObject({ provider: 'zoom' });
      expect(back.body.data.providers.teams.configured).toBe(true);
      const test = await api().post('/api/v1/meetings/provider/test').set(as(admin)).expect(200);
      expect(test.body.data).toEqual({ provider: 'zoom', ok: true });
    });
  });

  describe('scheduling', () => {
    it('needs a provider, then creates the call there and invites the track’s students', async () => {
      const none = await api().post('/api/v1/meetings').set(as(admin)).send(body()).expect(422);
      expect(none.body.code).toBe('MEETING_PROVIDER_NOT_SET');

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
      expect(global.body.data).toMatchObject({ min_attendance_percentage: 50, is_default: true });
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(tutor))
        .send({ min_attendance_percentage: 5 })
        .expect(403);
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

  describe('rescheduling', () => {
    const move = (id: string, user: TestUser, changes: Record<string, unknown>) =>
      api().put(`/api/v1/meetings/${id}`).set(as(user)).send(changes);
    const later = { start_time: '2027-01-22T14:00:00.000Z', end_time: '2027-01-22T15:30:00.000Z' };

    it('moves the call on the provider it was made on, and saves nothing if that refuses', async () => {
      await choose({ provider: 'zoom', zoom }).expect(200);
      const meeting = await create(tutor);
      // The active provider changes; the meeting still belongs to Zoom.
      await choose({ provider: 'teams', teams }).expect(200);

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
