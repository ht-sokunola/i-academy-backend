import request from 'supertest';
import { CohortStatus, Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  lastEmailTo,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';
const MISSING = '0190a000-0000-7000-8000-000000000000';
const BASE = '/api/v1/certificates';

interface Certificate {
  id: string;
  code: string;
  serial: string;
  status: string;
  studentId: string;
  recipientName: string;
  verifyUrl: string;
}

describe('Certificates', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;
  let tutor: TestUser;
  let trainer: TestUser;
  let ada: TestUser;
  let bola: TestUser;
  let chidi: TestUser;
  let dayo: TestUser;
  let adaId: string;
  let bolaId: string;
  let chidiId: string;
  let dayoId: string;
  let cyber: string;
  let cloud: string;
  let cohortId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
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
          startDate: new Date('2026-03-01'),
          endDate: new Date('2026-09-01'),
          maxStudents: 30,
          status: CohortStatus.COMPLETED,
          tracks: { create: [{ trackId: cyber }, { trackId: cloud }] },
        },
      })
    ).id;
    // The tutor teaches Cybersecurity; the trainer teaches Cloud.
    tutor = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber, role: 'Lead' } } },
    });
    trainer = await createUser(ctx, Role.TRAINER);
    await ctx.prisma.tutor.create({
      data: { userId: trainer.id, tracks: { create: { trackId: cloud, role: 'Lead' } } },
    });
    ada = await createUser(ctx, Role.STUDENT, 'ada@example.com');
    bola = await createUser(ctx, Role.STUDENT, 'bola@example.com');
    chidi = await createUser(ctx, Role.STUDENT, 'chidi@example.com');
    dayo = await createUser(ctx, Role.STUDENT, 'dayo@example.com');
    const place = async (
      user: TestUser,
      firstName: string,
      trackId: string,
      status: StudentStatus,
    ) => {
      await ctx.prisma.profile.update({
        where: { userId: user.id },
        data: { firstName, lastName: 'Okafor', phone: '+2348030000000' },
      });
      return (
        await ctx.prisma.student.update({
          where: { userId: user.id },
          data: { cohortId, trackId, status },
        })
      ).id;
    };
    adaId = await place(ada, 'Ada', cyber, StudentStatus.GRADUATED);
    bolaId = await place(bola, 'Bola', cyber, StudentStatus.GRADUATED);
    chidiId = await place(chidi, 'Chidi', cyber, StudentStatus.ENROLLED);
    dayoId = await place(dayo, 'Dayo', cloud, StudentStatus.GRADUATED);
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const issue = async (studentId: string, by: TestUser = admin, title?: string) => {
    const res = await api().post(BASE).set(as(by)).send({ studentId, title }).expect(201);
    return res.body.data as Certificate;
  };
  const revoke = (id: string, by: TestUser = admin, reason = 'Issued to the wrong person') =>
    api().post(`${BASE}/${id}/revoke`).set(as(by)).send({ reason });

  describe('issuing to one student', () => {
    it('gives a graduate a certificate with a code, a serial and the names as printed', async () => {
      const res = await api().post(BASE).set(as(admin)).send({ studentId: adaId }).expect(201);
      expect(res.body.data).toMatchObject({
        status: 'ISSUED',
        title: 'Certificate of Completion',
        recipientName: 'Ada Okafor',
        trackName: 'Cybersecurity',
        cohortName: 'Cohort 7',
        studentId: adaId,
        cohortId,
        trackId: cyber,
        issuedAt: new Date(NOW).toISOString(),
        revokedAt: null,
        revokedReason: null,
        issuedByName: 'Kemi Adebayo',
      });
      const { code, serial, verifyUrl } = res.body.data as Certificate;
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
      expect(serial).toMatch(/^HTA-CERT-2027-\d{6}$/);
      expect(verifyUrl).toBe(`https://portal.test/verify/${code}`);
    });

    it('numbers certificates in order and never repeats a code', async () => {
      const first = await issue(adaId);
      const second = await issue(bolaId);
      const number = (serial: string) => Number(serial.split('-').pop());
      expect(number(second.serial)).toBe(number(first.serial) + 1);
      expect(second.code).not.toBe(first.code);
    });

    it('takes a custom title', async () => {
      const certificate = await issue(adaId, superAdmin, 'Certificate of Distinction');
      expect(certificate).toMatchObject({ title: 'Certificate of Distinction' });
    });

    it('is for admins only', async () => {
      for (const user of [tutor, trainer, ada]) {
        await api().post(BASE).set(as(user)).send({ studentId: adaId }).expect(403);
      }
      await api().post(BASE).send({ studentId: adaId }).expect(401);
      expect(await ctx.prisma.certificate.count()).toBe(0);
    });

    it('refuses a student who has not graduated, is not placed, or does not exist', async () => {
      const notYet = await api().post(BASE).set(as(admin)).send({ studentId: chidiId }).expect(422);
      expect(notYet.body).toMatchObject({ code: 'INVALID_STATUS_CHANGE', field: 'studentId' });

      await ctx.prisma.student.update({ where: { id: bolaId }, data: { trackId: null } });
      await api().post(BASE).set(as(admin)).send({ studentId: bolaId }).expect(400);
      await api().post(BASE).set(as(admin)).send({ studentId: MISSING }).expect(400);
      await api().post(BASE).set(as(admin)).send({ studentId: 'nope' }).expect(400);
      await api().post(BASE).set(as(admin)).send({ studentId: adaId, title: 'x' }).expect(400);
      expect(await ctx.prisma.certificate.count()).toBe(0);
    });

    it('emails the graduate the verify link, and queues nothing when it refuses', async () => {
      const certificate = await issue(adaId);
      const email = await lastEmailTo(ctx, ada.email);
      expect(email).toMatchObject({
        templateKey: 'certificate-issued',
        subject: 'Your Certificate of Completion - Heirs Tech Academy',
      });
      expect(email?.payload.data).toMatchObject({
        Name: 'Ada',
        RecipientName: 'Ada Okafor',
        TrackName: 'Cybersecurity',
        CohortName: 'Cohort 7',
        Serial: certificate.serial,
        IssuedOn: '20 January 2027',
        VerifyUrl: `https://portal.test/verify/${certificate.code}`,
      });
      await api().post(BASE).set(as(admin)).send({ studentId: chidiId }).expect(422);
      expect(await lastEmailTo(ctx, chidi.email)).toBeNull();
    });
  });

  describe('one live certificate per student, cohort and track', () => {
    it('refuses a second one while the first stands', async () => {
      await issue(adaId);
      const again = await api().post(BASE).set(as(admin)).send({ studentId: adaId }).expect(409);
      expect(again.body).toMatchObject({ code: 'CONFLICT', field: 'studentId' });
      expect(await ctx.prisma.certificate.count()).toBe(1);
    });

    it('allows a new one after a revocation, with a new code and serial', async () => {
      const first = await issue(adaId);
      await revoke(first.id).expect(200);
      const second = await issue(adaId);
      expect(second.code).not.toBe(first.code);
      expect(second.serial).not.toBe(first.serial);
      expect(await ctx.prisma.certificate.count({ where: { studentId: adaId } })).toBe(2);
    });

    it('is enforced by the database, not only by the check before it', async () => {
      const first = await issue(adaId);
      const copy = await ctx.prisma.certificate.findUniqueOrThrow({ where: { id: first.id } });
      await expect(
        ctx.prisma.certificate.create({
          data: { ...copy, id: MISSING, code: 'AAAAAAAAAAAA', serial: 'HTA-CERT-2027-999999' },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('allows the same student a certificate for another track', async () => {
      await issue(adaId);
      await ctx.prisma.student.update({ where: { id: adaId }, data: { trackId: cloud } });
      const second = await issue(adaId);
      expect(second).toMatchObject({ trackName: 'Cloud' });
    });
  });

  describe('bulk issue', () => {
    it('previews who qualifies and who would be skipped, and why', async () => {
      await issue(bolaId);
      const emma = await createUser(ctx, Role.STUDENT, 'emma@example.com');
      await ctx.prisma.profile.update({
        where: { userId: emma.id },
        data: { firstName: ' ', lastName: '' },
      });
      await ctx.prisma.student.update({
        where: { userId: emma.id },
        data: { cohortId, trackId: cyber, status: StudentStatus.GRADUATED },
      });

      const res = await api()
        .get(`${BASE}/candidates?cohortId=${cohortId}&trackId=${cyber}`)
        .set(as(admin))
        .expect(200);
      expect(res.body.data.eligible).toEqual([
        { studentId: adaId, studentNumber: expect.any(String), name: 'Ada Okafor' },
      ]);
      const reasons = Object.fromEntries(
        (res.body.data.skipped as { name: string; reason: string }[]).map((row) => [
          row.name,
          row.reason,
        ]),
      );
      expect(reasons).toEqual({
        'Bola Okafor': 'ALREADY_CERTIFIED',
        'Chidi Okafor': 'NOT_GRADUATED',
        '': 'NO_NAME',
      });
      expect(res.body.data.skipped[0].message).toEqual(expect.any(String));
      // A preview writes nothing.
      expect(await ctx.prisma.certificate.count()).toBe(1);
    });

    it('issues to every graduate without one and reports the rest', async () => {
      await issue(bolaId);
      const res = await api()
        .post(`${BASE}/bulk`)
        .set(as(admin))
        .send({ cohortId, trackId: cyber })
        .expect(200);
      expect(res.body.data.issued).toHaveLength(1);
      expect(res.body.data.issued[0]).toMatchObject({ studentId: adaId, status: 'ISSUED' });
      expect(
        (res.body.data.skipped as { studentId: string; reason: string }[])
          .map((row) => [row.studentId, row.reason])
          .sort(),
      ).toEqual(
        [
          [bolaId, 'ALREADY_CERTIFIED'],
          [chidiId, 'NOT_GRADUATED'],
        ].sort(),
      );
      expect((await lastEmailTo(ctx, ada.email))?.templateKey).toBe('certificate-issued');
      // Dayo is on another track, so this bulk issue never touched them.
      expect(await ctx.prisma.certificate.count({ where: { studentId: dayoId } })).toBe(0);

      // Running it again issues nothing new.
      const again = await api()
        .post(`${BASE}/bulk`)
        .set(as(admin))
        .send({ cohortId, trackId: cyber })
        .expect(200);
      expect(again.body.data.issued).toHaveLength(0);
      expect(again.body.data.skipped).toHaveLength(3);
      expect(await ctx.prisma.certificate.count()).toBe(2);
    });

    it('is for admins only, and needs a real cohort and track', async () => {
      const body = { cohortId, trackId: cyber };
      for (const user of [tutor, trainer, ada]) {
        await api().post(`${BASE}/bulk`).set(as(user)).send(body).expect(403);
        await api()
          .get(`${BASE}/candidates?cohortId=${cohortId}&trackId=${cyber}`)
          .set(as(user))
          .expect(403);
      }
      const unknown = await api()
        .post(`${BASE}/bulk`)
        .set(as(admin))
        .send({ cohortId: MISSING, trackId: cyber })
        .expect(400);
      expect(unknown.body).toMatchObject({ field: 'cohortId' });
      await api().post(`${BASE}/bulk`).set(as(admin)).send({ cohortId }).expect(400);
      await api().get(`${BASE}/candidates?cohortId=${cohortId}`).set(as(admin)).expect(400);
    });
  });

  describe('revoking', () => {
    it('marks it revoked with who, when and why, and sends no email', async () => {
      const certificate = await issue(adaId);
      const before = await ctx.prisma.emailOutbox.count();
      ctx.clock.advance(3_600_000);
      const res = await revoke(certificate.id, superAdmin, 'Graduation was recorded in error');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: certificate.id,
        status: 'REVOKED',
        revokedAt: new Date(new Date(NOW).getTime() + 3_600_000).toISOString(),
        revokedReason: 'Graduation was recorded in error',
        revokedByName: 'Kemi Adebayo',
      });
      const row = await ctx.prisma.certificate.findUniqueOrThrow({ where: { id: certificate.id } });
      expect(row.revokedById).toBe(superAdmin.id);
      expect(await ctx.prisma.emailOutbox.count()).toBe(before);
    });

    it('needs a reason, an existing certificate and one that still stands', async () => {
      const certificate = await issue(adaId);
      await api().post(`${BASE}/${certificate.id}/revoke`).set(as(admin)).send({}).expect(400);
      await revoke(certificate.id, admin, 'no').expect(400);
      await revoke(MISSING).expect(404);
      await revoke(certificate.id).expect(200);
      await revoke(certificate.id).expect(409);
    });

    it('is for admins only', async () => {
      const certificate = await issue(adaId);
      for (const user of [tutor, trainer, ada]) await revoke(certificate.id, user).expect(403);
      const row = await ctx.prisma.certificate.findUniqueOrThrow({ where: { id: certificate.id } });
      expect(row.status).toBe('ISSUED');
    });
  });

  describe('listing and reading', () => {
    let adaCert: Certificate;
    let bolaCert: Certificate;
    let dayoCert: Certificate;

    beforeEach(async () => {
      adaCert = await issue(adaId);
      ctx.clock.advance(60_000);
      bolaCert = await issue(bolaId);
      ctx.clock.advance(60_000);
      dayoCert = await issue(dayoId);
      await revoke(bolaCert.id).expect(200);
    });

    const idsOf = (res: request.Response) => (res.body.data as Certificate[]).map((row) => row.id);

    it('shows admins every certificate, newest first, with a count per status', async () => {
      const res = await api().get(BASE).set(as(admin)).expect(200);
      expect(idsOf(res)).toEqual([dayoCert.id, bolaCert.id, adaCert.id]);
      expect(res.body.pagination).toMatchObject({ page: 1, total: 3, totalPages: 1 });
      expect(res.body.stats).toEqual({ ISSUED: 2, REVOKED: 1 });
      await api().get(BASE).set(as(superAdmin)).expect(200);
    });

    it('filters by status, cohort, track, student and search, and pages', async () => {
      const revoked = await api().get(`${BASE}?status=REVOKED`).set(as(admin)).expect(200);
      expect(idsOf(revoked)).toEqual([bolaCert.id]);
      // The counts ignore the status filter, so the tabs never change under the reader.
      expect(revoked.body.stats).toEqual({ ISSUED: 2, REVOKED: 1 });

      const byTrack = await api().get(`${BASE}?trackId=${cloud}`).set(as(admin)).expect(200);
      expect(idsOf(byTrack)).toEqual([dayoCert.id]);
      expect(byTrack.body.stats).toEqual({ ISSUED: 1, REVOKED: 0 });

      const byCohort = await api().get(`${BASE}?cohortId=${cohortId}`).set(as(admin)).expect(200);
      expect(idsOf(byCohort)).toHaveLength(3);
      await api().get(`${BASE}?cohortId=${MISSING}`).set(as(admin)).expect(200);

      const byStudent = await api().get(`${BASE}?studentId=${adaId}`).set(as(admin)).expect(200);
      expect(idsOf(byStudent)).toEqual([adaCert.id]);

      const byName = await api().get(`${BASE}?search=ada`).set(as(admin)).expect(200);
      expect(idsOf(byName)).toEqual([adaCert.id]);
      const bySerial = await api()
        .get(`${BASE}?search=${dayoCert.serial.toLowerCase()}`)
        .set(as(admin))
        .expect(200);
      expect(idsOf(bySerial)).toEqual([dayoCert.id]);

      const paged = await api().get(`${BASE}?limit=2&page=2`).set(as(admin)).expect(200);
      expect(idsOf(paged)).toEqual([adaCert.id]);
      expect(paged.body.pagination).toMatchObject({ page: 2, limit: 2, total: 3, totalPages: 2 });
      await api().get(`${BASE}?status=LOST`).set(as(admin)).expect(400);
    });

    it('shows trainers and tutors the certificates on their own tracks only', async () => {
      const mine = await api().get(BASE).set(as(tutor)).expect(200);
      expect(idsOf(mine).sort()).toEqual([adaCert.id, bolaCert.id].sort());
      expect(mine.body.stats).toEqual({ ISSUED: 1, REVOKED: 1 });
      // Asking for another track by id does not widen the scope.
      const other = await api().get(`${BASE}?trackId=${cloud}`).set(as(tutor)).expect(200);
      expect(idsOf(other)).toEqual([]);
      expect(idsOf(await api().get(BASE).set(as(trainer)).expect(200))).toEqual([dayoCert.id]);

      await api().get(`${BASE}/${adaCert.id}`).set(as(tutor)).expect(200);
      await api().get(`${BASE}/${dayoCert.id}`).set(as(tutor)).expect(404);
      await api().get(`${BASE}/${dayoCert.id}`).set(as(trainer)).expect(200);
    });

    it('keeps the list from students and from anyone signed out', async () => {
      await api().get(BASE).set(as(ada)).expect(403);
      await api().get(BASE).expect(401);
      await api().get(`${BASE}/mine`).expect(401);
      await api().get(`${BASE}/${adaCert.id}`).expect(401);
    });

    it('shows a student their own certificates and nobody else’s', async () => {
      const mine = await api().get(`${BASE}/mine`).set(as(ada)).expect(200);
      expect(idsOf(mine)).toEqual([adaCert.id]);
      // A holder is not told which member of staff issued it.
      expect(mine.body.data[0]).not.toHaveProperty('issuedByName');
      expect(mine.body.data[0]).toMatchObject({ verifyUrl: adaCert.verifyUrl, status: 'ISSUED' });

      // A revoked one is still shown to its holder, as revoked.
      const bolas = await api().get(`${BASE}/mine`).set(as(bola)).expect(200);
      expect(bolas.body.data).toHaveLength(1);
      expect(bolas.body.data[0]).toMatchObject({ id: bolaCert.id, status: 'REVOKED' });

      expect(idsOf(await api().get(`${BASE}/mine`).set(as(chidi)).expect(200))).toEqual([]);
      expect(idsOf(await api().get(`${BASE}/mine`).set(as(admin)).expect(200))).toEqual([]);

      const own = await api().get(`${BASE}/${adaCert.id}`).set(as(ada)).expect(200);
      expect(own.body.data).not.toHaveProperty('issuedByName');
      await api().get(`${BASE}/${dayoCert.id}`).set(as(ada)).expect(404);
      await api().get(`${BASE}/${dayoCert.id}/pdf`).set(as(ada)).expect(404);
      await api().get(`${BASE}/${MISSING}`).set(as(admin)).expect(404);
      await api().get(`${BASE}/not-an-id`).set(as(admin)).expect(400);
    });
  });

  describe('public verification', () => {
    it('confirms an issued certificate to anyone, with the printed facts only', async () => {
      const certificate = await issue(adaId);
      const res = await api().get(`${BASE}/verify/${certificate.code}`).expect(200);
      expect(res.body).toEqual({
        success: true,
        data: {
          status: 'ISSUED',
          serial: certificate.serial,
          title: 'Certificate of Completion',
          recipientName: 'Ada Okafor',
          trackName: 'Cybersecurity',
          cohortName: 'Cohort 7',
          issuedAt: new Date(NOW).toISOString(),
          revokedAt: null,
        },
      });
    });

    it('leaks no contact details, ids or staff names', async () => {
      const certificate = await issue(adaId);
      await revoke(certificate.id, admin, 'A private reason').expect(200);
      const res = await api().get(`${BASE}/verify/${certificate.code}`).expect(200);
      const text = JSON.stringify(res.body);
      const student = await ctx.prisma.student.findUniqueOrThrow({ where: { id: adaId } });
      for (const secret of [
        ada.email,
        ada.id,
        adaId,
        student.studentNumber,
        '+2348030000000',
        certificate.id,
        cohortId,
        cyber,
        admin.id,
        admin.email,
        'Kemi',
        'A private reason',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('says a revoked certificate is revoked, and when', async () => {
      const certificate = await issue(adaId);
      ctx.clock.advance(60_000);
      await revoke(certificate.id).expect(200);
      const res = await api().get(`${BASE}/verify/${certificate.code}`).expect(200);
      expect(res.body.data).toMatchObject({
        status: 'REVOKED',
        recipientName: 'Ada Okafor',
        revokedAt: new Date(new Date(NOW).getTime() + 60_000).toISOString(),
      });
      expect(res.body.data).not.toHaveProperty('revokedReason');
    });

    it('accepts the code as people type it', async () => {
      const { code } = await issue(adaId);
      const typed = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`.toLowerCase();
      await api().get(`${BASE}/verify/${typed}`).expect(200);
    });

    it('gives the same "not found" for an unknown code, a malformed one, a serial and an id', async () => {
      const certificate = await issue(adaId);
      const answers = [];
      for (const code of [
        '000000000000',
        'nope',
        certificate.serial,
        certificate.id,
        '%27%20OR%201%3D1',
      ]) {
        const res = await api().get(`${BASE}/verify/${code}`).expect(404);
        answers.push({ code: res.body.code, message: res.body.message });
      }
      expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
      expect(answers[0]).toEqual({
        code: 'NOT_FOUND',
        message: 'No certificate matches this code.',
      });
    });

    it('is rate limited per address', async () => {
      let limited = 0;
      for (let i = 0; i < 35; i += 1) {
        const res = await api().get(`${BASE}/verify/000000000000`);
        if (res.status === 429) limited += 1;
        else expect(res.status).toBe(404);
      }
      expect(limited).toBe(5);
    });
  });

  describe('the PDF', () => {
    it('returns a one-page PDF named after the serial', async () => {
      const certificate = await issue(adaId);
      const res = await api()
        .get(`${BASE}/${certificate.id}/pdf`)
        .set(as(admin))
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="${certificate.serial}.pdf"`,
      );
      const body = res.body as Buffer;
      expect(body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(body.subarray(-6).toString('latin1')).toContain('%%EOF');
      expect(body.length).toBeGreaterThan(1000);
      expect(Number(res.headers['content-length'])).toBe(body.length);
      // Exactly one page, A4 landscape.
      const text = body.toString('latin1');
      expect(text.match(/\/Type \/Page\b/g)).toHaveLength(1);
      expect(text).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
    });

    it('goes to admins, the track’s teachers and the holder, and to nobody else', async () => {
      const certificate = await issue(adaId);
      const path = `${BASE}/${certificate.id}/pdf`;
      for (const user of [superAdmin, admin, tutor, ada]) {
        const res = await api().get(path).set(as(user)).expect(200);
        expect(res.headers['content-type']).toBe('application/pdf');
      }
      await api().get(path).set(as(trainer)).expect(404);
      await api().get(path).set(as(bola)).expect(404);
      await api().get(path).expect(401);
      await api().get(`${BASE}/${MISSING}/pdf`).set(as(admin)).expect(404);
    });

    it('is refused once the certificate is revoked', async () => {
      const certificate = await issue(adaId);
      await revoke(certificate.id).expect(200);
      const res = await api().get(`${BASE}/${certificate.id}/pdf`).set(as(ada)).expect(409);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body).toMatchObject({ success: false, code: 'CONFLICT' });
    });

    it('prints a name the built-in fonts cannot draw as its base letters', async () => {
      await ctx.prisma.profile.update({
        where: { userId: ada.id },
        data: { firstName: 'Olúwaṣẹ́gun', lastName: 'Ọbáfẹ́mi' },
      });
      const certificate = await issue(adaId);
      // The record keeps the name exactly as it is.
      expect(certificate.recipientName).toBe('Olúwaṣẹ́gun Ọbáfẹ́mi');
      await api().get(`${BASE}/${certificate.id}/pdf`).set(as(admin)).expect(200);
    });
  });

  describe('audit', () => {
    it('records each issue, bulk issue and revocation, and not the reads', async () => {
      await ctx.prisma.auditLog.deleteMany();
      const certificate = await issue(adaId);
      await api()
        .post(`${BASE}/bulk`)
        .set(as(admin))
        .send({ cohortId, trackId: cyber })
        .expect(200);
      await revoke(certificate.id, superAdmin).expect(200);
      await api().get(BASE).set(as(admin)).expect(200);
      await api().get(`${BASE}/verify/${certificate.code}`).expect(200);
      // The audit row is written after the response has gone out.
      await new Promise((resolve) => setTimeout(resolve, 300));

      const rows = await ctx.prisma.auditLog.findMany({
        where: { path: { startsWith: BASE } },
        orderBy: { createdAt: 'asc' },
        select: { method: true, path: true, statusCode: true, userId: true, userRole: true },
      });
      expect(rows).toEqual([
        { method: 'POST', path: BASE, statusCode: 201, userId: admin.id, userRole: 'ADMIN' },
        {
          method: 'POST',
          path: `${BASE}/bulk`,
          statusCode: 200,
          userId: admin.id,
          userRole: 'ADMIN',
        },
        {
          method: 'POST',
          path: `${BASE}/${certificate.id}/revoke`,
          statusCode: 200,
          userId: superAdmin.id,
          userRole: 'SUPER_ADMIN',
        },
      ]);
    });
  });
});
