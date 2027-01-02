import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { CohortStatus, Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import { MeetingMailer } from '../src/modules/meetings/meeting-mailer.service';
import { MeetingReminders } from '../src/modules/notifications/meeting-reminders.service';
import { emailFaults } from './helpers/email-slots';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

// Wednesday 20 January 2027, noon in Lagos (11:00 UTC). The reminder goes out 60 minutes ahead.
const NOW = '2027-01-20T12:00:00+01:00';
const ALL_ON = {
  email_enabled: true,
  update_emails: true,
  reminder_emails: true,
  result_emails: true,
};

describe('Meeting reminders', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let tutor: TestUser;
  let ada: TestUser;
  let bola: TestUser;
  let cohortId: string;
  let trackId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => {
    await mailed();
    await ctx.app.close();
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  /** Meeting emails are queued after the request answers; this waits for them. */
  const mailed = () => ctx.app.get(MeetingMailer).idle();
  const sweep = () => ctx.app.get(ClsService).run(() => ctx.app.get(MeetingReminders).sweep());
  const emailsTo = async (email: string) =>
    (
      await ctx.prisma.emailOutbox.findMany({
        where: { toEmail: email },
        orderBy: { queuedAt: 'asc' },
      })
    ).map((row) => row.templateKey);
  const remindersTo = async (email: string) =>
    (
      await ctx.prisma.emailOutbox.findMany({
        where: { toEmail: email, templateKey: 'meeting-reminder' },
        orderBy: { queuedAt: 'asc' },
      })
    ).map((row) => ({
      subject: row.subject,
      userId: row.userId,
      data: ctx.outbox.openPayload(row.payloadEnc!).data,
    }));
  const prefer = (user: TestUser, changes: Partial<typeof ALL_ON>) =>
    api()
      .put('/api/v1/notifications/preferences')
      .set(as(user))
      .send({ ...ALL_ON, ...changes })
      .expect(200);
  const create = async (overrides: Record<string, unknown> = {}) => {
    const res = await api()
      .post('/api/v1/meetings')
      .set(as(tutor))
      .send({
        title: 'Week 3 class',
        description: 'Threat modelling',
        meeting_type: 'scheduled',
        start_time: '2027-01-21T09:00:00.000Z',
        end_time: '2027-01-21T10:00:00.000Z',
        timezone: 'Africa/Lagos',
        cohort_id: cohortId,
        track_id: trackId,
        attendees: ['guest@example.com'],
        ...overrides,
      })
      .expect(201);
    await mailed();
    return res.body.data as { id: string };
  };
  const move = async (id: string, start: string) => {
    await api()
      .put(`/api/v1/meetings/${id}`)
      .set(as(tutor))
      .send({ start_time: start })
      .expect(200);
    await mailed();
  };

  beforeEach(async () => {
    await mailed();
    await resetState(ctx);
    ctx.clock.set(NOW);
    ctx.meetings.reset();
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    tutor = await createUser(ctx, Role.TUTOR);
    ada = await createUser(ctx, Role.STUDENT);
    bola = await createUser(ctx, Role.STUDENT);
    trackId = (
      await ctx.prisma.track.create({
        data: { name: 'Cybersecurity', description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
      })
    ).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-01-04'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: { trackId } },
        },
      })
    ).id;
    for (const student of [ada, bola]) {
      await ctx.prisma.student.update({
        where: { userId: student.id },
        data: { cohortId, trackId, status: StudentStatus.ENROLLED },
      });
    }
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId } } },
    });
    await api()
      .put('/api/v1/meetings/provider')
      .set(as(superAdmin))
      .send({
        provider: 'zoom',
        zoom: { account_id: 'acc', client_id: 'cid', client_secret: 'zoom-secret' },
      })
      .expect(200);
  });

  it('reminds everyone invited, organiser and guests included, once, an hour before', async () => {
    await create();
    expect(await sweep()).toBe(0);
    ctx.clock.set('2027-01-21T07:59:00.000Z');
    expect(await sweep()).toBe(0);

    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(4);
    const [reminder, ...more] = await remindersTo(ada.email);
    expect(more).toEqual([]);
    expect(reminder).toMatchObject({
      subject: 'Reminder: Week 3 class starts at 10:00',
      userId: ada.id,
    });
    expect(reminder.data).toMatchObject({
      Name: 'Kemi Adebayo',
      Email: ada.email,
      MeetingTitle: 'Week 3 class',
      // 09:00 UTC is 10:00 in Lagos.
      MeetingTime: 'Thursday 21 January 2027, 10:00 to 11:00',
      Timezone: 'Africa/Lagos (GMT+1)',
      StartsAt: '10:00',
      OrganizerName: 'Kemi Adebayo',
      JoinUrl: 'https://meet.example/zoom-1',
    });
    expect(await remindersTo(bola.email)).toHaveLength(1);
    expect(await remindersTo(tutor.email)).toHaveLength(1);
    expect(await remindersTo('guest@example.com')).toHaveLength(1);

    // The worker looks every minute until the meeting starts: nothing more is written.
    for (const at of ['08:01', '08:30', '08:59', '09:00', '09:30']) {
      ctx.clock.set(`2027-01-21T${at}:00.000Z`);
      expect(await sweep()).toBe(0);
    }
    expect(await remindersTo(ada.email)).toHaveLength(1);
  });

  it('fills every slot of the email, for a guest with no name too', async () => {
    await create();
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(4);
    const rows = await ctx.prisma.emailOutbox.findMany({
      where: { templateKey: 'meeting-reminder' },
    });
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const payload = ctx.outbox.openPayload(row.payloadEnc!);
      expect({ to: row.toEmail, faults: emailFaults('meeting-reminder', payload) }).toEqual({
        to: row.toEmail,
        faults: [],
      });
    }
    const [guest] = await remindersTo('guest@example.com');
    expect(guest.data.Name).toBe('there');
  });

  it('still reminds, late, when the worker was down at the hour mark', async () => {
    await create();
    ctx.clock.set('2027-01-21T08:40:00.000Z');
    expect(await sweep()).toBe(4);
    // But not once it has started.
    await ctx.prisma.emailOutbox.deleteMany({ where: { templateKey: 'meeting-reminder' } });
    ctx.clock.set('2027-01-21T09:00:00.000Z');
    expect(await sweep()).toBe(0);
  });

  it('leaves out a student who has withdrawn since they were invited', async () => {
    await create();
    await ctx.prisma.student.update({
      where: { userId: ada.id },
      data: { status: StudentStatus.WITHDRAWN },
    });
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(3);
    expect(await remindersTo(ada.email)).toEqual([]);
    expect(await remindersTo(bola.email)).toHaveLength(1);
  });

  it('says nothing more to someone who withdrew, unless they were invited by name', async () => {
    const meeting = await create();
    const named = await createUser(ctx, Role.STUDENT);
    await api()
      .post(`/api/v1/meetings/${meeting.id}/participants`)
      .set(as(tutor))
      .send({ email: named.email })
      .expect(201);
    await ctx.prisma.student.updateMany({
      where: { userId: { in: [ada.id, named.id] } },
      data: { status: StudentStatus.WITHDRAWN },
    });
    await move(meeting.id, '2027-01-21T14:00:00.000Z');
    await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(tutor)).expect(200);
    await mailed();
    expect(await emailsTo(ada.email)).toEqual(['meeting-scheduled']);
    expect(await emailsTo(named.email)).toEqual(['meeting-rescheduled', 'meeting-cancelled']);
    expect(await emailsTo(bola.email)).toEqual([
      'meeting-scheduled',
      'meeting-rescheduled',
      'meeting-cancelled',
    ]);
  });

  it('never reminds about a cancelled meeting', async () => {
    const meeting = await create();
    ctx.clock.set('2027-01-21T07:00:00.000Z');
    await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(tutor)).expect(200);
    await mailed();
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(0);
    expect(await emailsTo(ada.email)).toEqual(['meeting-scheduled', 'meeting-cancelled']);
  });

  it('follows a meeting that is moved: nothing at the old time, one reminder at the new', async () => {
    const meeting = await create();
    // Moved to the afternoon well before the reminder was due.
    ctx.clock.set('2027-01-21T06:00:00.000Z');
    await move(meeting.id, '2027-01-21T14:00:00.000Z');
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(0);
    expect(await remindersTo(ada.email)).toEqual([]);

    ctx.clock.set('2027-01-21T13:00:00.000Z');
    expect(await sweep()).toBe(4);
    expect(await sweep()).toBe(0);
    const [reminder, ...more] = await remindersTo(ada.email);
    expect(more).toEqual([]);
    expect(reminder.subject).toBe('Reminder: Week 3 class starts at 15:00');
    expect(reminder.data.MeetingTime).toBe('Thursday 21 January 2027, 15:00 to 16:00');
  });

  it('reminds again for the new time when a meeting moves after its reminder went out', async () => {
    const meeting = await create();
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(4);

    ctx.clock.set('2027-01-21T08:10:00.000Z');
    await move(meeting.id, '2027-01-21T16:00:00.000Z');
    expect(await sweep()).toBe(0);
    ctx.clock.set('2027-01-21T15:00:00.000Z');
    expect(await sweep()).toBe(4);
    expect((await remindersTo(ada.email)).map((reminder) => reminder.data.StartsAt)).toEqual([
      '10:00',
      '17:00',
    ]);

    // Moved again with less than an hour to go: the "rescheduled" email is the notice.
    ctx.clock.set('2027-01-21T15:30:00.000Z');
    await move(meeting.id, '2027-01-21T16:15:00.000Z');
    expect(await sweep()).toBe(0);
    ctx.clock.set('2027-01-21T16:00:00.000Z');
    expect(await sweep()).toBe(0);
    expect(await remindersTo(ada.email)).toHaveLength(2);
  });

  it('sends none for a meeting scheduled inside the hour', async () => {
    await create({
      start_time: '2027-01-20T11:30:00.000Z',
      end_time: '2027-01-20T12:30:00.000Z',
    });
    expect(await sweep()).toBe(0);
    ctx.clock.set('2027-01-20T11:15:00.000Z');
    expect(await sweep()).toBe(0);
    expect(await emailsTo(ada.email)).toEqual(['meeting-scheduled']);
  });

  it('leaves out people who switched reminders, or all optional email, off', async () => {
    await prefer(ada, { reminder_emails: false });
    await prefer(tutor, { email_enabled: false });
    await create();
    ctx.clock.set('2027-01-21T08:00:00.000Z');
    expect(await sweep()).toBe(2);
    expect(await remindersTo(ada.email)).toEqual([]);
    expect(await remindersTo(tutor.email)).toEqual([]);
    expect(await remindersTo(bola.email)).toHaveLength(1);
    expect(await remindersTo('guest@example.com')).toHaveLength(1);
    // Ada turned off reminders only: she was still invited.
    expect(await emailsTo(ada.email)).toEqual(['meeting-scheduled']);

    // Switching them back on before it starts is honoured; nobody else is mailed twice.
    await prefer(ada, {});
    ctx.clock.set('2027-01-21T08:20:00.000Z');
    expect(await sweep()).toBe(1);
    expect(await remindersTo(ada.email)).toHaveLength(1);
    expect(await remindersTo(bola.email)).toHaveLength(1);
  });

  it('keeps invitations, changes and cancellations from people who switched those emails off', async () => {
    await prefer(ada, { email_enabled: false });
    await prefer(bola, { reminder_emails: false, result_emails: false });
    const meeting = await create();
    await move(meeting.id, '2027-01-22T14:00:00.000Z');
    await api().delete(`/api/v1/meetings/${meeting.id}`).set(as(tutor)).expect(200);
    await mailed();
    const all = ['meeting-scheduled', 'meeting-rescheduled', 'meeting-cancelled'];
    expect(await emailsTo(ada.email)).toEqual([]);
    expect(await emailsTo(bola.email)).toEqual(all);
    expect(await emailsTo('guest@example.com')).toEqual(all);
  });
});
