import request from 'supertest';
import {
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
  UserStatus,
} from '../src/generated/prisma/enums';
import {
  NOTICE_RULES,
  NoticeKind,
  NotificationPolicy,
} from '../src/modules/notifications/notification-policy.service';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

describe('Notifications', () => {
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
  afterAll(async () => ctx.app.close());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const body = (overrides: Record<string, unknown> = {}) => ({
    title: 'Class moved',
    message: 'Tomorrow’s class starts at 10:00.',
    notification_type: 'announcement',
    priority: 'high',
    // The portal's form sends these empty.
    cohort: '',
    action_url: '',
    icon_url: '',
    ...overrides,
  });
  const create = async (user: TestUser, overrides: Record<string, unknown> = {}) =>
    (await api().post('/api/v1/notifications').set(as(user)).send(body(overrides)).expect(201)).body
      .data as { notification_id: string; status: string; total_recipients: number };
  const inbox = async (user: TestUser, query = '') =>
    (await api().get(`/api/v1/notifications/me${query}`).set(as(user)).expect(200)).body.data as {
      notifications: { notification_id: string; title: string; is_read: boolean }[];
      total: number;
      unread: number;
    };

  beforeEach(async () => {
    await resetState(ctx);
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
      data: { trackId: cloud, status: StudentStatus.ENROLLED },
    });
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber } } },
    });
  });

  it('is a draft until sent, then lands in every active inbox once', async () => {
    const draft = await create(admin);
    expect(draft).toMatchObject({ status: 'draft', total_recipients: 0 });
    expect((await inbox(ada)).total).toBe(0);

    await ctx.prisma.user.update({ where: { id: bola.id }, data: { status: UserStatus.INACTIVE } });
    const sent = await api()
      .post(`/api/v1/notifications/${draft.notification_id}/send`)
      .set(as(admin))
      .expect(200);
    // The tutor and Ada; not the sender, not the inactive account.
    expect(sent.body.data).toMatchObject({ total_recipients: 2, successful: 2, failed: 0 });

    const again = await api()
      .post(`/api/v1/notifications/${draft.notification_id}/send`)
      .set(as(admin))
      .expect(409);
    expect(again.body.code).toBe('NOTIFICATION_ALREADY_SENT');

    const mine = await inbox(ada);
    expect(mine).toMatchObject({ total: 1, unread: 1 });
    expect(mine.notifications[0]).toMatchObject({ title: 'Class moved', is_read: false });
    expect((await inbox(admin)).total).toBe(0);

    const list = await api()
      .get('/api/v1/notifications?page=1&page_size=10')
      .set(as(admin))
      .expect(200);
    expect(list.body.data).toMatchObject({ total: 1, page: 1, page_size: 10 });
    expect(list.body.data.notifications[0]).toMatchObject({
      status: 'sent',
      total_recipients: 2,
      successful_deliveries: 2,
      failed_deliveries: 0,
      read_count: 0,
    });
  });

  it('tracks what each person has read', async () => {
    const first = await create(admin, { send_immediately: true });
    const second = await create(admin, { title: 'Second', send_immediately: true });
    expect(first.status).toBe('sent');

    await api()
      .post(`/api/v1/notifications/me/${first.notification_id}/read`)
      .set(as(ada))
      .expect(200);
    expect(await inbox(ada)).toMatchObject({ total: 2, unread: 1 });
    expect((await inbox(ada, '?unread_only=true')).notifications.map((n) => n.title)).toEqual([
      'Second',
    ]);
    // One person reading changes nobody else's inbox.
    expect((await inbox(tutor)).unread).toBe(2);

    const count = await api().get('/api/v1/notifications/me/unread-count').set(as(ada)).expect(200);
    expect(count.body.data).toEqual({ unread: 1 });
    const all = await api().post('/api/v1/notifications/me/read-all').set(as(ada)).expect(200);
    expect(all.body.data).toEqual({ marked: 1 });
    expect((await inbox(ada)).unread).toBe(0);

    const detail = await api()
      .get(`/api/v1/notifications/${first.notification_id}`)
      .set(as(admin))
      .expect(200);
    expect(detail.body.data.read_count).toBe(1);

    // Someone it was not sent to cannot mark it; deleting removes it from inboxes.
    await api()
      .post(`/api/v1/notifications/me/${first.notification_id}/read`)
      .set(as(admin))
      .expect(404);
    await api()
      .delete(`/api/v1/notifications/${second.notification_id}`)
      .set(as(admin))
      .expect(200);
    expect((await inbox(ada)).total).toBe(1);
  });

  it('targets a cohort or named people, and hides what has expired', async () => {
    const byCohort = await create(admin, { cohort: 'cohort 7', send_immediately: true });
    expect(byCohort.total_recipients).toBe(1);
    expect((await inbox(ada)).total).toBe(1);
    expect((await inbox(bola)).total).toBe(0);

    const named = await create(admin, {
      target_user_ids: [bola.id, bola.id, admin.id],
      expires_at: '2027-01-21T00:00:00Z',
      send_immediately: true,
    });
    expect(named.total_recipients).toBe(1);
    expect((await inbox(bola)).total).toBe(1);
    ctx.clock.set('2027-01-22T00:00:00Z');
    expect(await inbox(bola)).toMatchObject({ total: 0, unread: 0 });
    ctx.clock.set('2027-01-20T12:00:00+01:00');

    const unknown = await api()
      .post('/api/v1/notifications')
      .set(as(admin))
      .send(body({ cohort: 'Cohort 99' }))
      .expect(400);
    expect(unknown.body.field).toBe('cohort');
    // Reaching nobody is an error and leaves the draft unsent.
    const empty = await create(admin, { target_user_ids: [admin.id] });
    const res = await api()
      .post(`/api/v1/notifications/${empty.notification_id}/send`)
      .set(as(admin))
      .expect(400);
    expect(res.body.code).toBe('NO_RECIPIENTS');
  });

  it('leaves out students who have withdrawn, unless they are named', async () => {
    const fromTutor = await create(tutor);
    await ctx.prisma.student.update({
      where: { userId: ada.id },
      data: { status: StudentStatus.WITHDRAWN },
    });
    const byCohort = await create(admin, { cohort: 'Cohort 7' });
    // An admin's message to everyone reaches the others and passes them by.
    await create(admin, { send_immediately: true });
    expect((await inbox(ada)).total).toBe(0);
    expect((await inbox(bola)).total).toBe(1);
    for (const [draft, sender] of [
      [byCohort, admin],
      [fromTutor, tutor],
    ] as const) {
      const res = await api()
        .post(`/api/v1/notifications/${draft.notification_id}/send`)
        .set(as(sender))
        .expect(400);
      expect(res.body.code).toBe('NO_RECIPIENTS');
    }
    expect((await inbox(ada)).total).toBe(0);
    const named = await create(admin, { target_user_ids: [ada.id], send_immediately: true });
    expect(named.total_recipients).toBe(1);
  });

  it('keeps a tutor to their own students and their own notifications', async () => {
    const fromAdmin = await create(admin);
    const fromTutor = await create(tutor, { target_user_ids: [ada.id, bola.id, admin.id] });
    const sent = await api()
      .post(`/api/v1/notifications/${fromTutor.notification_id}/send`)
      .set(as(tutor))
      .expect(200);
    // Only Ada is on a track this tutor teaches.
    expect(sent.body.data.total_recipients).toBe(1);
    expect((await inbox(bola)).total).toBe(0);
    expect((await inbox(admin)).total).toBe(0);

    const list = await api().get('/api/v1/notifications').set(as(tutor)).expect(200);
    expect(list.body.data.total).toBe(1);
    await api()
      .get(`/api/v1/notifications/${fromAdmin.notification_id}`)
      .set(as(tutor))
      .expect(404);
    await api()
      .post(`/api/v1/notifications/${fromAdmin.notification_id}/send`)
      .set(as(tutor))
      .expect(404);
    await api()
      .delete(`/api/v1/notifications/${fromAdmin.notification_id}`)
      .set(as(tutor))
      .expect(404);

    await api().get('/api/v1/notifications').set(as(ada)).expect(403);
    await api().post('/api/v1/notifications').set(as(ada)).send(body()).expect(403);
    await api().get('/api/v1/notifications/me').expect(401);
  });

  it('says how many people a draft will reach, by the same audience the send uses', async () => {
    const count = async (id: string, user: TestUser) =>
      (await api().get(`/api/v1/notifications/${id}/recipients/count`).set(as(user)).expect(200))
        .body.data as { notification_id: string; status: string; recipients: number };
    const send = async (id: string, user: TestUser) =>
      (await api().post(`/api/v1/notifications/${id}/send`).set(as(user)).expect(200)).body.data
        .total_recipients as number;

    // Everyone active but the caller: the tutor, Ada and Bola.
    const everyone = await create(admin);
    expect(await count(everyone.notification_id, admin)).toEqual({
      notification_id: everyone.notification_id,
      status: 'draft',
      recipients: 3,
    });
    // The preview follows the audience as it changes, and the send matches the last preview.
    await ctx.prisma.user.update({ where: { id: bola.id }, data: { status: UserStatus.INACTIVE } });
    expect((await count(everyone.notification_id, admin)).recipients).toBe(2);
    expect(await send(everyone.notification_id, admin)).toBe(2);
    // Once sent, it reports what it reached, whoever has joined or left since.
    await ctx.prisma.user.update({ where: { id: bola.id }, data: { status: UserStatus.ACTIVE } });
    expect(await count(everyone.notification_id, admin)).toMatchObject({
      status: 'sent',
      recipients: 2,
    });

    const byCohort = await create(admin, { cohort: 'Cohort 7' });
    expect((await count(byCohort.notification_id, admin)).recipients).toBe(1);
    const named = await create(admin, { target_user_ids: [bola.id, bola.id, admin.id] });
    expect((await count(named.notification_id, admin)).recipients).toBe(1);
    // Nobody: the preview says 0 where the send would refuse.
    const nobody = await create(admin, { target_user_ids: [admin.id] });
    expect((await count(nobody.notification_id, admin)).recipients).toBe(0);

    // A tutor only reaches students on their tracks, and the preview says so before the send.
    const fromTutor = await create(tutor, { target_user_ids: [ada.id, bola.id, admin.id] });
    expect((await count(fromTutor.notification_id, tutor)).recipients).toBe(1);
    expect(await send(fromTutor.notification_id, tutor)).toBe(1);
    // An admin previewing the tutor's other draft counts as the admin would send it.
    const tutorToAll = await create(tutor);
    expect((await count(tutorToAll.notification_id, tutor)).recipients).toBe(1);
    expect((await count(tutorToAll.notification_id, admin)).recipients).toBe(3);

    // Nothing is written by looking.
    expect(
      await ctx.prisma.notificationRecipient.count({
        where: { notificationId: { in: [byCohort.notification_id, named.notification_id] } },
      }),
    ).toBe(0);
    const path = `/api/v1/notifications/${byCohort.notification_id}/recipients/count`;
    await api().get(path).set(as(tutor)).expect(404);
    await api().get(path).set(as(ada)).expect(403);
    await api().get(path).expect(401);
  });

  it('pages with limit as well as page_size', async () => {
    for (const title of ['One', 'Two', 'Three']) {
      await create(admin, { title, send_immediately: true });
    }
    const list = (query: string) => api().get(`/api/v1/notifications${query}`).set(as(admin));

    const byLimit = await list('?page=2&limit=2').expect(200);
    expect(byLimit.body.data).toMatchObject({ total: 3, page: 2, page_size: 2, total_pages: 2 });
    expect(byLimit.body.data.notifications).toHaveLength(1);
    const bySize = await list('?page=2&page_size=2').expect(200);
    expect(bySize.body.data.notifications).toEqual(byLimit.body.data.notifications);
    // page_size wins when both are sent; neither keeps the default.
    expect((await list('?limit=1&page_size=3').expect(200)).body.data.page_size).toBe(3);
    expect((await list('').expect(200)).body.data.page_size).toBe(20);
    await list('?limit=0').expect(400);
    await list('?limit=101').expect(400);
    await list('?limit=lots').expect(400);
    await list('?size=5').expect(400);

    const mine = await inbox(ada, '?limit=2');
    expect(mine.notifications).toHaveLength(2);
    expect(mine.total).toBe(3);
  });

  it('rejects unsafe links and markup', async () => {
    for (const action_url of ['javascript:alert(1)', 'http://example.com', '//evil.example']) {
      const res = await api()
        .post('/api/v1/notifications')
        .set(as(admin))
        .send(body({ action_url }))
        .expect(400);
      expect(res.body.field).toBe('action_url');
    }
    const ok = await api()
      .post('/api/v1/notifications')
      .set(as(admin))
      .send(
        body({
          title: '<b>Hello</b><script>x</script>',
          action_url: '/student/resources',
          icon_url: 'https://example.com/i.png',
        }),
      )
      .expect(201);
    expect(ok.body.data.title).not.toContain('<');
    expect(ok.body.data).toMatchObject({
      action_url: '/student/resources',
      icon_url: 'https://example.com/i.png',
    });
    await api()
      .post('/api/v1/notifications')
      .set(as(admin))
      .send(body({ notification_type: 'party' }))
      .expect(400);
  });

  it('stores preferences per person', async () => {
    const defaults = await api()
      .get(`/api/v1/notifications/preferences?user_id=${ada.id}`)
      .set(as(ada))
      .expect(200);
    expect(defaults.body.data).toEqual({
      email_enabled: true,
      update_emails: true,
      reminder_emails: true,
      result_emails: true,
      inbox_copy_emails: false,
    });
    const next = {
      email_enabled: false,
      update_emails: false,
      reminder_emails: false,
      result_emails: true,
      inbox_copy_emails: false,
    };
    const put = await api()
      .put(`/api/v1/notifications/preferences?user_id=${ada.id}`)
      .set(as(ada))
      .send(next)
      .expect(200);
    expect(put.body.data).toEqual(next);
    const saved = await api().get('/api/v1/notifications/preferences').set(as(ada)).expect(200);
    expect(saved.body.data).toEqual(next);

    await api()
      .get(`/api/v1/notifications/preferences?user_id=${ada.id}`)
      .set(as(bola))
      .expect(403);
    await api()
      .put(`/api/v1/notifications/preferences?user_id=${ada.id}`)
      .set(as(bola))
      .send(next)
      .expect(403);
    const viaAdmin = await api()
      .get(`/api/v1/notifications/preferences?user_id=${ada.id}`)
      .set(as(admin))
      .expect(200);
    expect(viaAdmin.body.data).toEqual(next);
    await api()
      .put('/api/v1/notifications/preferences')
      .set(as(ada))
      .send({ ...next, email_enabled: 'yes' })
      .expect(400);
    // It is a replacement: every switch has to be there.
    for (const missing of Object.keys(next)) {
      const res = await api()
        .put('/api/v1/notifications/preferences')
        .set(as(ada))
        .send({ ...next, [missing]: undefined })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(missing);
    }
    await api()
      .put('/api/v1/notifications/preferences')
      .set(as(ada))
      .send({ ...next, sms_alerts: true })
      .expect(400);
  });

  describe('the names the switches used to have', () => {
    const put = (user: TestUser, body: Record<string, unknown>) =>
      api().put('/api/v1/notifications/preferences').set(as(user)).send(body);
    const OLD = {
      email_notifications: true,
      sms_notifications: true,
      push_notifications: false,
      weekly_reports: false,
    };

    it('are accepted on input, and answered in the current names only', async () => {
      const res = await put(ada, OLD).expect(200);
      expect(res.body.data).toEqual({
        email_enabled: true,
        update_emails: true,
        reminder_emails: false,
        result_emails: false,
        inbox_copy_emails: true,
      });
      const saved = await api().get('/api/v1/notifications/preferences').set(as(ada)).expect(200);
      expect(saved.body.data).toEqual(res.body.data);
      expect(
        await ctx.prisma.notificationPreference.findUnique({ where: { userId: ada.id } }),
      ).toMatchObject({
        emailEnabled: true,
        updateEmails: true,
        reminderEmails: false,
        resultEmails: false,
        inboxCopyEmails: true,
      });
    });

    it('leave the switch they never had as it is stored', async () => {
      await put(ada, {
        email_enabled: true,
        update_emails: false,
        reminder_emails: true,
        result_emails: true,
        inbox_copy_emails: false,
      }).expect(200);
      // A portal from before the rename saves: it cannot know about `update_emails`.
      const res = await put(ada, { ...OLD, email_notifications: false }).expect(200);
      expect(res.body.data).toEqual({
        email_enabled: false,
        update_emails: false,
        reminder_emails: false,
        result_emails: false,
        inbox_copy_emails: true,
      });
    });

    it('give way to the current name when both are sent, and may be mixed', async () => {
      const res = await put(ada, {
        email_enabled: true,
        email_notifications: false,
        update_emails: true,
        push_notifications: true,
        result_emails: false,
        sms_notifications: false,
      }).expect(200);
      expect(res.body.data).toEqual({
        email_enabled: true,
        update_emails: true,
        reminder_emails: true,
        result_emails: false,
        inbox_copy_emails: false,
      });
    });

    it('are held to the same rules: all four, and booleans', async () => {
      const res = await put(ada, { ...OLD, weekly_reports: undefined }).expect(400);
      expect(JSON.stringify(res.body)).toContain('result_emails');
      await put(ada, { ...OLD, push_notifications: 'no' }).expect(400);
    });
  });

  describe('what the preferences decide', () => {
    const ALL_ON = {
      email_enabled: true,
      update_emails: true,
      reminder_emails: true,
      result_emails: true,
      inbox_copy_emails: true,
    };
    const prefer = (user: TestUser, changes: Partial<typeof ALL_ON>) =>
      api()
        .put('/api/v1/notifications/preferences')
        .set(as(user))
        .send({ ...ALL_ON, ...changes })
        .expect(200);
    const policy = () => ctx.app.get(NotificationPolicy);
    const kinds = Object.keys(NOTICE_RULES) as NoticeKind[];
    /** The kinds whose email this person would be sent. */
    const emailed = async (userId: string | null) => {
      const allowed: NoticeKind[] = [];
      for (const kind of kinds) if (await policy().maySend(kind, userId)) allowed.push(kind);
      return allowed;
    };
    const without = (...off: NoticeKind[]) => kinds.filter((kind) => !off.includes(kind));
    const TRANSACTIONAL: NoticeKind[] = [
      'account.setup',
      'account.password_reset',
      'account.security',
      'application.link',
      'application.progress',
      'application.entry_test',
      'application.decision',
      'application.onboarding',
      'staff.email',
      'certificate.issued',
    ];

    it('sends someone who never saved any everything but the email copies', async () => {
      expect(await emailed(ada.id)).toEqual(without('notification.copy'));
      // Someone with no account (an outside guest at a meeting) is treated the same.
      expect(await emailed(null)).toEqual(without('notification.copy'));
    });

    it('lets each switch stop its own emails and no others', async () => {
      await prefer(ada, { update_emails: false });
      expect(await emailed(ada.id)).toEqual(
        without(
          'session.scheduled',
          'session.rescheduled',
          'session.cancelled',
          'assessment.assigned',
          'assessment.expired',
        ),
      );

      await prefer(ada, { reminder_emails: false });
      expect(await emailed(ada.id)).toEqual(without('session.reminder', 'assessment.reminder'));

      await prefer(ada, { result_emails: false });
      expect(await emailed(ada.id)).toEqual(without('assessment.graded'));

      await prefer(ada, { inbox_copy_emails: false });
      expect(await emailed(ada.id)).toEqual(without('notification.copy'));

      await prefer(ada, {});
      expect(await emailed(ada.id)).toEqual(kinds);
      // One person's choices are theirs alone.
      expect(await emailed(bola.id)).toEqual(without('notification.copy'));
    });

    it('never switches transactional mail off, and the email switch stops all the rest', async () => {
      await prefer(ada, { email_enabled: false });
      expect(await emailed(ada.id)).toEqual(TRANSACTIONAL);
      await prefer(ada, {
        email_enabled: false,
        update_emails: false,
        reminder_emails: false,
        result_emails: false,
        inbox_copy_emails: false,
      });
      expect(await emailed(ada.id)).toEqual(TRANSACTIONAL);
      // The inbox has no switch.
      expect(await policy().maySend('session.reminder', ada.id, 'in_app')).toBe(true);
    });

    it('answers for many people at once, keeping their order', async () => {
      await prefer(ada, { reminder_emails: false });
      const people = [
        { userId: ada.id, tag: 'ada' },
        { userId: null, tag: 'guest' },
        { userId: bola.id, tag: 'bola' },
      ];
      const tags = async (kind: NoticeKind) =>
        (await policy().recipients(kind, people)).map((person) => person.tag);
      expect(await tags('session.reminder')).toEqual(['guest', 'bola']);
      expect(await tags('session.scheduled')).toEqual(['ada', 'guest', 'bola']);
      expect(await tags('notification.copy')).toEqual(['ada']);
      expect(await tags('account.password_reset')).toEqual(['ada', 'guest', 'bola']);
    });
  });

  describe('email copies', () => {
    const copiesTo = (user: TestUser) =>
      ctx.prisma.emailOutbox.findMany({
        where: { toEmail: user.email, templateKey: 'notification-copy' },
      });
    const wants = (user: TestUser, changes: Record<string, boolean> = {}) =>
      api()
        .put('/api/v1/notifications/preferences')
        .set(as(user))
        .send({
          email_enabled: true,
          update_emails: true,
          reminder_emails: true,
          result_emails: true,
          inbox_copy_emails: true,
          ...changes,
        })
        .expect(200);

    it('go to nobody unless they asked, and then once, with the notification as written', async () => {
      await wants(ada);
      const draft = await create(admin, { action_url: '/student/schedule' });
      expect(await ctx.prisma.emailOutbox.count()).toBe(0);

      await api()
        .post(`/api/v1/notifications/${draft.notification_id}/send`)
        .set(as(admin))
        .expect(200);
      const [copy, ...more] = await copiesTo(ada);
      expect(more).toEqual([]);
      expect(copy).toMatchObject({ subject: 'Class moved', userId: ada.id, status: 'QUEUED' });
      const payload = ctx.outbox.openPayload(copy.payloadEnc!);
      expect(payload.data).toMatchObject({
        Name: 'Kemi',
        Email: ada.email,
        Title: 'Class moved',
        Message: 'Tomorrow’s class starts at 10:00.',
        SenderName: 'Kemi Adebayo',
      });
      expect(payload.html?.Action).toContain('href="https://portal.test/student/schedule"');
      // Everyone still has it in their inbox; only Ada asked for the email.
      expect((await inbox(bola)).total).toBe(1);
      expect(await copiesTo(bola)).toEqual([]);
      expect(await copiesTo(tutor)).toEqual([]);

      // A second click is refused, so nothing more is written.
      await api()
        .post(`/api/v1/notifications/${draft.notification_id}/send`)
        .set(as(admin))
        .expect(409);
      expect(await copiesTo(ada)).toHaveLength(1);
    });

    it('are sent with "send immediately" too, and stop with the email switch', async () => {
      await wants(ada);
      await wants(bola, { email_enabled: false });
      await create(admin, { send_immediately: true, message: 'Line one\n<b>Line two</b>' });
      const [copy] = await copiesTo(ada);
      // Stored as plain text (markup is stripped on the way in), line breaks kept.
      expect(ctx.outbox.openPayload(copy.payloadEnc!).data.Message).toBe('Line one\nLine two');
      expect(ctx.outbox.openPayload(copy.payloadEnc!).html?.Action).toBe('');
      expect((await inbox(bola)).total).toBe(1);
      expect(await copiesTo(bola)).toEqual([]);
    });
  });
});
