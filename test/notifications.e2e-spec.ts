import request from 'supertest';
import { Role } from '../src/generated/prisma/enums';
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

describe('Email preferences', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let ada: TestUser;
  let bola: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  beforeEach(async () => {
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    ada = await createUser(ctx, Role.STUDENT);
    bola = await createUser(ctx, Role.STUDENT);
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
    });
    const next = {
      email_enabled: false,
      update_emails: false,
      reminder_emails: false,
      result_emails: true,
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
      });
    });

    it('leave the switch they never had as it is stored', async () => {
      await put(ada, {
        email_enabled: true,
        update_emails: false,
        reminder_emails: true,
        result_emails: true,
      }).expect(200);
      // A portal from before the rename saves: it cannot know about `update_emails`.
      const res = await put(ada, { ...OLD, email_notifications: false }).expect(200);
      expect(res.body.data).toEqual({
        email_enabled: false,
        update_emails: false,
        reminder_emails: false,
        result_emails: false,
      });
    });

    it('give way to the current name when both are sent, and may be mixed', async () => {
      const res = await put(ada, {
        email_enabled: true,
        email_notifications: false,
        update_emails: true,
        push_notifications: true,
        result_emails: false,
      }).expect(200);
      expect(res.body.data).toEqual({
        email_enabled: true,
        update_emails: true,
        reminder_emails: true,
        result_emails: false,
      });
    });

    it('are held to the same rules: all of them, and booleans', async () => {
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
      'certificate.issued',
    ];

    it('sends someone who never saved any everything', async () => {
      expect(await emailed(ada.id)).toEqual(kinds);
      // Someone with no account (an outside guest at a meeting) is treated the same.
      expect(await emailed(null)).toEqual(kinds);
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

      await prefer(ada, {});
      expect(await emailed(ada.id)).toEqual(kinds);
      // One person's choices are theirs alone.
      expect(await emailed(bola.id)).toEqual(kinds);
    });

    it('never switches transactional mail off, and the email switch stops all the rest', async () => {
      await prefer(ada, { email_enabled: false });
      expect(await emailed(ada.id)).toEqual(TRANSACTIONAL);
      await prefer(ada, {
        email_enabled: false,
        update_emails: false,
        reminder_emails: false,
        result_emails: false,
      });
      expect(await emailed(ada.id)).toEqual(TRANSACTIONAL);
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
      expect(await tags('account.password_reset')).toEqual(['ada', 'guest', 'bola']);
    });
  });
});
