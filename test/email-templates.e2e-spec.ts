import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { CLOCK } from '../src/core/clock/clock';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import {
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
  TutorStatus,
  UserStatus,
} from '../src/generated/prisma/enums';
import { EmailDispatchService } from '../src/modules/email/email-dispatch.service';
import { EmailOutboxRepository } from '../src/modules/email/email-outbox.repository';
import { EmailRenderer } from '../src/modules/email/email-renderer.service';
import { PermanentEmailError } from '../src/modules/email/email.types';
import { MemoryEmailSender } from '../src/modules/email/senders/memory-email.sender';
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
const PDF = Buffer.from('%PDF-1.4 timetable').toString('base64');

/** A sender that refuses one address for good, like a mailbox that does not exist. */
class PickySender extends MemoryEmailSender {
  refuse = '';
  override send(message: Parameters<MemoryEmailSender['send']>[0]): Promise<string> {
    if (message.to === this.refuse)
      return Promise.reject(new PermanentEmailError('No such mailbox'));
    return super.send(message);
  }
}

describe('Email templates and bulk messages', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let sender: PickySender;
  let dispatcher: EmailDispatchService;
  let admin: TestUser;
  let cohortId: string;
  let cloud: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
    storage = ctx.app.get(ObjectStorage);
    sender = new PickySender();
    // The worker's side of the outbox, built here so a test can deliver what the api queued.
    dispatcher = new EmailDispatchService(
      ctx.app.get(EmailOutboxRepository, { strict: false }),
      ctx.outbox,
      new EmailRenderer(),
      sender,
      ctx.app.get(CLOCK),
      storage,
      ctx.app.get(ConfigService),
    );
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    storage.files.clear();
    sender.clear();
    sender.refuse = '';
    admin = await createUser(ctx, Role.ADMIN);
    cloud = (
      await ctx.prisma.track.create({
        data: { name: 'Cloud', description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
      })
    ).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: [{ trackId: cloud }] },
        },
      })
    ).id;
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const deliver = async () => {
    const queued = await ctx.prisma.emailOutbox.findMany({ where: { status: 'QUEUED' } });
    const cls = ctx.app.get(ClsService);
    for (const row of queued) await cls.run(() => dispatcher.dispatch(row.id, true));
  };
  const student = async (email: string, firstName: string, placed = true) => {
    const user = await insertUser(ctx, Role.STUDENT, { email, firstName });
    await ctx.prisma.student.update({
      where: { userId: user.id },
      data: placed
        ? { cohortId, trackId: cloud, status: StudentStatus.ENROLLED }
        : { status: StudentStatus.ENROLLED },
    });
    return user;
  };
  const template = {
    name: 'Welcome',
    subject: 'Welcome to {{ .CohortName }}, {{ .Name }}',
    body: 'Hello <b>{{ .Name }}</b>,\nyou are on {{ .TrackName }}.<script>alert(1)</script>',
    placeholders: ['Name', 'CohortName', 'TrackName'],
  };

  it('never writes to students who have withdrawn', async () => {
    await student('ada@example.com', 'Ada');
    const gone = await student('gone@example.com', 'Gone');
    await ctx.prisma.student.update({
      where: { userId: gone.id },
      data: { status: StudentStatus.WITHDRAWN },
    });
    for (const target of [
      { recipientType: 'STUDENTS' },
      { recipientType: 'COHORT', recipientFilter: { cohortId } },
      { recipientType: 'TRACK', recipientFilter: { trackId: cloud } },
    ]) {
      const res = await api()
        .post('/api/v1/email-templates/send')
        .set(as(admin))
        .send({ subject: 'Hi', body: 'Hello', ...target })
        .expect(200);
      expect(res.body.data.totalRecipients).toBe(1);
    }
  });

  it('keeps templates for admins', async () => {
    const created = await api()
      .post('/api/v1/email-templates')
      .set(as(admin))
      .send(template)
      .expect(201);
    const id = created.body.data.id as string;
    expect(created.body.data).toMatchObject({
      name: 'Welcome',
      subject: template.subject,
      body: template.body,
      placeholders: ['Name', 'CohortName', 'TrackName'],
      createdBy: { id: admin.id },
      messageCount: 0,
    });
    await api().post('/api/v1/email-templates').set(as(admin)).send({ name: 'x' }).expect(400);

    const list = await api().get('/api/v1/email-templates?search=welc').set(as(admin)).expect(200);
    expect(list.body.pagination.total).toBe(1);
    await api().get(`/api/v1/email-templates/${id}`).set(as(admin)).expect(200);
    const updated = await api()
      .put(`/api/v1/email-templates/${id}`)
      .set(as(admin))
      .send({ name: 'Welcome <i>back</i>' })
      .expect(200);
    expect(updated.body.data).toMatchObject({ name: 'Welcome back', body: template.body });
    await api()
      .put(`/api/v1/email-templates/${MISSING}`)
      .set(as(admin))
      .send({ name: 'x' })
      .expect(404);

    const tutor = await createUser(ctx, Role.TUTOR);
    await api().get('/api/v1/email-templates').set(as(tutor)).expect(403);
    await api().post('/api/v1/email-templates/send').set(as(tutor)).send({}).expect(403);

    const removed = await api().delete(`/api/v1/email-templates/${id}`).set(as(admin)).expect(200);
    expect(removed.body).toEqual({ success: true, data: null });
    await api().get(`/api/v1/email-templates/${id}`).set(as(admin)).expect(404);
  });

  it('queues one email per recipient and counts deliveries as the worker sends them', async () => {
    await student('ada@example.com', 'Ada <Obi>');
    await student('bola@example.com', 'Bola');
    await student('elsewhere@example.com', 'Chi', false);
    const inactive = await student('gone@example.com', 'Gone');
    await ctx.prisma.user.update({
      where: { id: inactive.id },
      data: { status: UserStatus.INACTIVE },
    });
    const saved = await api()
      .post('/api/v1/email-templates')
      .set(as(admin))
      .send(template)
      .expect(201);

    const res = await api()
      .post('/api/v1/email-templates/send')
      .set(as(admin))
      .send({
        templateId: saved.body.data.id,
        recipientType: 'COHORT',
        recipientFilter: { cohortId },
        attachments: [
          { fileName: 'time table.pdf', contentType: 'application/pdf', base64Data: PDF },
        ],
      })
      .expect(200);
    expect(res.body.data).toMatchObject({
      status: 'SENDING',
      totalRecipients: 2,
      successCount: 0,
      failCount: 0,
      recipientType: 'COHORT',
      template: { id: saved.body.data.id, name: 'Welcome' },
      sentBy: { id: admin.id },
      sentAt: null,
    });
    const [file] = [...storage.files.keys()];
    expect(file).toContain(`broadcasts/${res.body.data.id as string}/`);

    sender.refuse = 'bola@example.com';
    await deliver();
    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email.to).toBe('ada@example.com');
    expect(email.email.subject).toBe('Welcome to Cohort 7, Ada <Obi> Adebayo');
    // Formatting the admin typed survives; a name cannot inject markup; scripts never run.
    expect(email.email.html).toContain('Hello <b>Ada &lt;Obi&gt; Adebayo</b>,');
    expect(email.email.html).toContain('you are on Cloud.');
    expect(email.email.html).not.toContain('<script>alert(1)');
    expect(email.email.attachments).toEqual([
      expect.objectContaining({ filename: 'time table.pdf', contentType: 'application/pdf' }),
    ]);

    const history = await api().get('/api/v1/email-templates/messages').set(as(admin)).expect(200);
    expect(history.body.data[0]).toMatchObject({
      status: 'SENT',
      totalRecipients: 2,
      successCount: 1,
      failCount: 1,
      sentAt: expect.any(String),
    });
    // The attachment is removed once every email is accounted for.
    expect(storage.files.size).toBe(0);
    const sent = await api()
      .get('/api/v1/email-templates/messages?status=SENT')
      .set(as(admin))
      .expect(200);
    expect(sent.body.pagination.total).toBe(1);
    const failed = await api()
      .get('/api/v1/email-templates/messages?status=FAILED')
      .set(as(admin))
      .expect(200);
    expect(failed.body.pagination.total).toBe(0);
  });

  it('sends a one-off message to staff groups and marks it failed when nothing gets through', async () => {
    const tutorUser = await insertUser(ctx, Role.TUTOR, {
      email: 'tutor@example.com',
      firstName: 'Tobi',
    });
    await ctx.prisma.tutor.create({ data: { userId: tutorUser.id, status: TutorStatus.ACTIVE } });
    const invited = await insertUser(ctx, Role.TUTOR, { email: 'invited@example.com' });
    await ctx.prisma.tutor.create({ data: { userId: invited.id, status: TutorStatus.INVITED } });

    const res = await api()
      .post('/api/v1/email-templates/send')
      .set(as(admin))
      .send({
        subject: 'Staff meeting',
        body: 'Friday at 10.\nSee you there.',
        recipientType: 'TUTORS',
      })
      .expect(200);
    expect(res.body.data).toMatchObject({ totalRecipients: 1, template: null });
    sender.refuse = 'tutor@example.com';
    await deliver();
    const row = await ctx.prisma.emailMessage.findUniqueOrThrow({
      where: { id: res.body.data.id },
    });
    expect(row).toMatchObject({ status: 'FAILED', successCount: 0, failCount: 1 });

    const admins = await api()
      .post('/api/v1/email-templates/send')
      .set(as(admin))
      .send({ subject: 'Hello', body: 'Line one\nLine two', recipientType: 'ADMINS' })
      .expect(200);
    expect(admins.body.data.totalRecipients).toBe(1);
    sender.refuse = '';
    await deliver();
    const last = sender.sent.at(-1)!;
    expect(last.to).toBe(admin.email);
    expect(last.email.html).toContain('Line one<br>\nLine two');
  });

  it('refuses a message with nobody to send to, no content or too much attached', async () => {
    const send = (body: object) =>
      api().post('/api/v1/email-templates/send').set(as(admin)).send(body);
    const base = { subject: 'Hi', body: 'Hello', recipientType: 'STUDENTS' };
    expect((await send(base).expect(400)).body.field).toBe('recipientType');
    expect((await send({ recipientType: 'ADMINS' }).expect(400)).body.field).toBe('subject');
    expect((await send({ ...base, templateId: MISSING }).expect(400)).body.field).toBe(
      'templateId',
    );
    expect((await send({ ...base, recipientType: 'COHORT' }).expect(400)).body.field).toBe(
      'recipientFilter',
    );
    expect(
      (
        await send({
          ...base,
          recipientType: 'TRACK',
          recipientFilter: { trackId: MISSING },
        }).expect(400)
      ).body.field,
    ).toBe('recipientFilter');
    // Sending is limited to five a minute; a sixth is turned away until the counter clears.
    await send(base).expect(429);
    await ctx.redis.flushdb();
    await send({ ...base, recipientType: 'EVERYONE' }).expect(400);
    await send({
      ...base,
      recipientType: 'ADMINS',
      attachments: [
        { fileName: 'x.exe', contentType: 'application/x-msdownload', base64Data: PDF },
      ],
    }).expect(400);
    const big = Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(3 * 1024 * 1024)]).toString(
      'base64',
    );
    const tooMuch = await send({
      ...base,
      recipientType: 'ADMINS',
      attachments: [
        { fileName: 'a.pdf', contentType: 'application/pdf', base64Data: big },
        { fileName: 'b.pdf', contentType: 'application/pdf', base64Data: big },
      ],
    });
    // Two 3 MB files are over the 5 MB total: refused by the body limit or by the total check.
    expect([400, 413]).toContain(tooMuch.status);
    expect(await ctx.prisma.emailMessage.count()).toBe(0);
    expect(storage.files.size).toBe(0);
  });
});
