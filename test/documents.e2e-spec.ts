import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import { Role } from '../src/generated/prisma/enums';
import { DocumentVerificationRunner } from '../src/modules/documents/document-verification.runner';
import {
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
} from '../src/modules/documents/reader/document-reader';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const PDF = Buffer.from('%PDF-1.7 a scanned passport');

describe('Document verification', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let runner: DocumentVerificationRunner;
  let reader: DocumentReader;
  let admin: TestUser;
  let tutor: TestUser;
  let kemi: TestUser;
  let bola: TestUser;
  /** A document on Kemi's student file. */
  let studentDoc: string;
  /** An onboarding form on Bola's application. */
  let applicationDoc: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    storage = ctx.app.get(ObjectStorage);
    runner = ctx.app.get(DocumentVerificationRunner);
    reader = ctx.app.get(DocumentReader);
  });
  afterAll(async () => ctx.app.close());
  afterEach(() => jest.restoreAllMocks());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const base = '/api/v1/verification';

  /** What a real reader would report for Kemi's passport. */
  const reading = (overrides: Partial<DocumentReading> = {}): DocumentReading => ({
    documentType: 'passport',
    confidence: 0.94,
    legible: true,
    signed: null,
    fullName: 'ADEBAYO, Kemi',
    dateOfBirth: null,
    documentNumber: 'A01234567',
    issuingBody: 'Nigeria Immigration Service',
    issueDate: '2024-02-01',
    expiryDate: '2029-01-31',
    ...overrides,
  });
  const reads = (overrides: Partial<DocumentReading> = {}) =>
    jest.spyOn(reader, 'read').mockResolvedValueOnce(reading(overrides));

  const submit = async (fileId: string, documentType?: string) =>
    (
      await api()
        .post(base)
        .set(as(admin))
        .send({ file_id: fileId, ...(documentType ? { document_type: documentType } : {}) })
        .expect(202)
    ).body.data as { task_id: string; file_id: string; status: string };
  const result = async (user: TestUser, fileId: string) =>
    (await api().get(`${base}/${fileId}`).set(as(user)).expect(200)).body.data as Record<
      string,
      any // eslint-disable-line @typescript-eslint/no-explicit-any
    >;

  beforeEach(async () => {
    await resetState(ctx);
    storage.files.clear();
    admin = await createUser(ctx, Role.ADMIN);
    tutor = await createUser(ctx, Role.TUTOR);
    kemi = await createUser(ctx, Role.STUDENT);
    bola = await createUser(ctx, Role.STUDENT, 'bola@example.com');

    const student = await ctx.prisma.student.findUniqueOrThrow({ where: { userId: kemi.id } });
    await storage.put('students/kemi/passport.pdf', PDF, 'application/pdf');
    studentDoc = (
      await ctx.prisma.studentDocument.create({
        data: {
          studentId: student.id,
          fileKey: 'students/kemi/passport.pdf',
          fileName: 'Kemi_Adebayo_passport.pdf',
          fileType: 'application/pdf',
        },
      })
    ).id;

    await storage.put('applications/bola/conduct.pdf', PDF, 'application/pdf');
    const application = await ctx.prisma.application.create({
      data: {
        applicantEmail: 'Bola@example.com',
        firstName: 'Bola',
        lastName: 'Ade',
        documents: {
          create: [
            {
              fileKey: 'applications/bola/conduct.pdf',
              fileName: 'conduct.pdf',
              fileType: 'application/pdf',
              ocrStatus: 'pending',
              ocrMetadata: { expectedType: 'code_of_conduct' },
              reviewStatus: 'pending',
            },
          ],
        },
      },
      include: { documents: true },
    });
    applicationDoc = application.documents[0].id;
  });

  describe('queueing and following a check', () => {
    it('answers at once with a task, and reports progress by file and by task', async () => {
      const before = await api().get(`${base}/status/${studentDoc}`).set(as(admin)).expect(200);
      expect(before.body.data).toMatchObject({ status: 'NOT_STARTED', task_id: null });
      await api().get(`${base}/${studentDoc}`).set(as(admin)).expect(404);

      const queued = await submit(studentDoc, 'Passport');
      expect(queued).toMatchObject({ file_id: studentDoc, status: 'PENDING' });

      const status = await api().get(`${base}/status/${studentDoc}`).set(as(admin)).expect(200);
      expect(status.body.data).toMatchObject({
        file_id: studentDoc,
        task_id: queued.task_id,
        status: 'PENDING',
        verification_status: null,
      });
      const task = await api().get(`${base}/task/${queued.task_id}`).set(as(admin)).expect(200);
      expect(task.body.data).toMatchObject({ status: 'PENDING', result: null, error: null });

      // Asking again while it waits does not start a second read.
      expect((await submit(studentDoc)).task_id).toBe(queued.task_id);
    });

    it('reads the file in the worker and verifies a document with nothing against it', async () => {
      const { task_id: taskId } = await submit(studentDoc, 'Passport');
      const read = reads();

      await expect(runner.run(taskId, false)).resolves.toBe('done');

      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'application/pdf', expectedType: 'passport' }),
      );
      expect(read.mock.calls[0][0].bytes.equals(PDF)).toBe(true);
      const data = await result(admin, studentDoc);
      expect(data).toMatchObject({
        file_id: studentDoc,
        source: 'student',
        status: 'COMPLETED',
        verification_status: 'verified',
        automatic_status: 'verified',
        reasons: [],
        document_type: 'passport',
        detected_type: 'passport',
        confidence: 0.94,
        decision: null,
        reader: 'fake',
        extracted_data: {
          full_name: 'ADEBAYO, Kemi',
          document_number: 'A01234567',
          expiry_date: '2029-01-31',
        },
      });
      expect(data.blob_url).toContain('students/kemi/passport.pdf');
      const task = await api().get(`${base}/task/${taskId}`).set(as(admin)).expect(200);
      expect(task.body.data).toMatchObject({
        status: 'COMPLETED',
        result: { file_id: studentDoc, verification_status: 'verified' },
      });
      // Running the same task again changes nothing.
      await expect(runner.run(taskId, false)).resolves.toBe('skipped');
    });

    it('keeps what was read sealed in the database and out of lists', async () => {
      const { task_id: taskId } = await submit(studentDoc);
      reads();
      await runner.run(taskId, true);

      const row = await ctx.prisma.documentVerification.findUniqueOrThrow({ where: { taskId } });
      expect(row.extractedEnc).toBeTruthy();
      expect(JSON.stringify(row)).not.toContain('A01234567');
      expect(JSON.stringify(row)).not.toContain('ADEBAYO');

      const list = await api().get(base).set(as(admin)).expect(200);
      expect(list.body.data).toMatchObject({ total: 1, page: 1, page_size: 20, has_next: false });
      expect(list.body.data.documents[0]).toMatchObject({
        file_id: studentDoc,
        status: 'COMPLETED',
      });
      expect(list.body.data.documents[0].extracted_data).toBeUndefined();
      expect(list.body.data.documents[0].blob_url).toBeUndefined();
    });

    it('rejects another person’s or an expired document, and says why without quoting it', async () => {
      const first = await submit(studentDoc, 'passport');
      reads({ fullName: 'Chidi Okeke', expiryDate: '2026-12-31' });
      await runner.run(first.task_id, true);

      const data = await result(admin, studentDoc);
      expect(data.verification_status).toBe('rejected');
      expect(data.reasons.map((reason: { code: string }) => reason.code)).toEqual([
        'name_mismatch',
        'expired',
      ]);
      expect(JSON.stringify(data.reasons)).not.toContain('Chidi');
    });

    it('sends the fake reader’s canned reading to a person, never to verified', async () => {
      const { task_id: taskId } = await submit(studentDoc, 'passport');
      await runner.run(taskId, true);
      const data = await result(admin, studentDoc);
      expect(data).toMatchObject({ status: 'COMPLETED', verification_status: 'needs_review' });
      expect(data.reasons[0].code).toBe('name_not_found');
    });

    it('retries a busy reader, and records a final failure for a person to look at', async () => {
      const { task_id: taskId } = await submit(studentDoc);
      jest.spyOn(reader, 'read').mockRejectedValueOnce(new DocumentReadError('Busy', true));
      await expect(runner.run(taskId, false)).rejects.toThrow('Busy');
      const waiting = await api().get(`${base}/task/${taskId}`).set(as(admin)).expect(200);
      expect(waiting.body.data.status).toBe('PROCESSING');

      jest
        .spyOn(reader, 'read')
        .mockRejectedValueOnce(new DocumentReadError('The model declined to read this.', false));
      await expect(runner.run(taskId, false)).resolves.toBe('failed');
      const data = await result(admin, studentDoc);
      expect(data).toMatchObject({
        status: 'FAILED',
        verification_status: 'needs_review',
        error: 'The model declined to read this.',
        extracted_data: null,
      });
      expect(data.reasons[0].code).toBe('not_read');

      // A failed check can be asked for again, under a new task.
      const again = await submit(studentDoc);
      expect(again.task_id).not.toBe(taskId);
      await api().get(`${base}/task/${taskId}`).set(as(admin)).expect(404);
    });

    it('does not send a file that is too large, of another kind, or not what it claims', async () => {
      const read = jest.spyOn(reader, 'read');
      const word = await ctx.prisma.studentDocument.create({
        data: {
          studentId: (await ctx.prisma.student.findUniqueOrThrow({ where: { userId: kemi.id } }))
            .id,
          fileKey: 'students/kemi/cv.docx',
          fileName: 'cv.docx',
          fileType: 'application/msword',
        },
      });
      const refused = await api().post(base).set(as(admin)).send({ file_id: word.id }).expect(422);
      expect(refused.body.code).toBe('DOCUMENT_NOT_READABLE');

      await storage.put(
        'students/kemi/passport.pdf',
        Buffer.from('MZ not a pdf'),
        'application/pdf',
      );
      const disguised = await submit(studentDoc);
      await expect(runner.run(disguised.task_id, false)).resolves.toBe('failed');

      await storage.put(
        'students/kemi/passport.pdf',
        Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]),
        'application/pdf',
      );
      const large = await submit(studentDoc);
      await expect(runner.run(large.task_id, false)).resolves.toBe('failed');
      expect(read).not.toHaveBeenCalled();
    });

    it('validates what is sent', async () => {
      await api().post(base).set(as(admin)).send({ file_id: 'nope' }).expect(400);
      await api().post(base).set(as(admin)).send({}).expect(400);
      await api()
        .post(base)
        .set(as(admin))
        .send({ file_id: '0198c0de-0000-7000-8000-000000000000' })
        .expect(404);
      await api().get(`${base}/not-a-uuid`).set(as(admin)).expect(400);
      await api().get(`${base}?verification_status=maybe`).set(as(admin)).expect(400);
    });
  });

  describe('application documents', () => {
    it('checks an onboarding form against the application and fills the document’s own columns', async () => {
      const queued = await submit(applicationDoc);
      reads({
        documentType: 'code_of_conduct',
        fullName: 'Bola Ade',
        signed: true,
        expiryDate: null,
        documentNumber: null,
      });
      const read = jest.mocked(reader.read);
      await runner.run(queued.task_id, true);

      // What was asked for at upload is what the reader is told.
      expect(read.mock.calls[0][0].expectedType).toBe('code_of_conduct');
      const data = await result(admin, applicationDoc);
      expect(data).toMatchObject({
        source: 'application',
        verification_status: 'verified',
        signature_detected: true,
        owner: { name: 'Bola Ade', email: 'Bola@example.com' },
      });
      const doc = await ctx.prisma.applicationDocument.findUniqueOrThrow({
        where: { id: applicationDoc },
      });
      expect(doc).toMatchObject({
        ocrStatus: 'completed',
        ocrError: null,
        classifiedType: 'code_of_conduct',
        classificationConf: 0.94,
        signatureDetected: true,
        ocrMetadata: { expectedType: 'code_of_conduct', typeMismatch: false, provider: 'fake' },
        // The onboarding review is a separate decision and is left alone.
        reviewStatus: 'pending',
        extractedText: null,
      });
    });

    it('flags the wrong form and an unsigned one', async () => {
      const wrong = await submit(applicationDoc);
      reads({ documentType: 'photo_media_consent', fullName: 'Bola Ade', expiryDate: null });
      await runner.run(wrong.task_id, true);
      expect((await result(admin, applicationDoc)).reasons[0].code).toBe('type_mismatch');
      const doc = await ctx.prisma.applicationDocument.findUniqueOrThrow({
        where: { id: applicationDoc },
      });
      expect(doc.ocrMetadata).toMatchObject({ typeMismatch: true });

      const unsigned = await submit(applicationDoc);
      reads({
        documentType: 'code_of_conduct',
        fullName: 'Bola Ade',
        signed: false,
        expiryDate: null,
      });
      await runner.run(unsigned.task_id, true);
      const data = await result(admin, applicationDoc);
      expect(data.verification_status).toBe('needs_review');
      expect(data.reasons[0].code).toBe('not_signed');
    });

    it('queues documents the portal marked for a check, once', async () => {
      await expect(runner.queueMarked(10)).resolves.toBe(1);
      await expect(runner.queueMarked(10)).resolves.toBe(0);
      const row = await ctx.prisma.documentVerification.findUniqueOrThrow({
        where: { applicationDocumentId: applicationDoc },
      });
      expect(row).toMatchObject({ status: 'PENDING', expectedType: 'code_of_conduct' });

      await runner.run(row.taskId, true);
      await expect(runner.queueMarked(10)).resolves.toBe(0);
      // "Run document verification" marks it again.
      await ctx.prisma.applicationDocument.update({
        where: { id: applicationDoc },
        data: { ocrStatus: 'pending' },
      });
      await expect(runner.queueMarked(10)).resolves.toBe(1);
    });

    it('finds requests that never reached the queue', async () => {
      const { task_id: taskId } = await submit(studentDoc);
      await expect(
        runner.findUnqueued(new Date(ctx.clock.now().getTime() - 1000), 10),
      ).resolves.toEqual([]);
      await expect(
        runner.findUnqueued(new Date(ctx.clock.now().getTime() + 1000), 10),
      ).resolves.toEqual([taskId]);
    });

    it('removes the check with the document', async () => {
      const { task_id: taskId } = await submit(studentDoc);
      reads();
      await runner.run(taskId, true);
      await ctx.prisma.studentDocument.delete({ where: { id: studentDoc } });
      expect(await ctx.prisma.documentVerification.count()).toBe(0);
    });
  });

  describe('who may see and do what', () => {
    beforeEach(async () => {
      for (const fileId of [studentDoc, applicationDoc]) {
        const { task_id: taskId } = await submit(fileId);
        await runner.run(taskId, true);
      }
    });

    it('needs a sign-in everywhere', async () => {
      await api().get(base).expect(401);
      await api().post(base).send({ file_id: studentDoc }).expect(401);
      await api().get(`${base}/${studentDoc}`).expect(401);
      await api().get(`${base}/status/${studentDoc}`).expect(401);
      await api().put(`${base}/${studentDoc}/decision`).send({ decision: 'verified' }).expect(401);
    });

    it('shows a student their own documents only', async () => {
      const mine = await api().get(base).set(as(kemi)).expect(200);
      expect(mine.body.data.total).toBe(1);
      expect(mine.body.data.documents[0].file_id).toBe(studentDoc);
      await api().get(`${base}/${studentDoc}`).set(as(kemi)).expect(200);
      await api().get(`${base}/status/${studentDoc}`).set(as(kemi)).expect(200);

      // Someone else's document looks like it does not exist.
      await api().get(`${base}/${applicationDoc}`).set(as(kemi)).expect(404);
      await api().get(`${base}/status/${applicationDoc}`).set(as(kemi)).expect(404);
      const theirs = await ctx.prisma.documentVerification.findUniqueOrThrow({
        where: { applicationDocumentId: applicationDoc },
      });
      await api().get(`${base}/task/${theirs.taskId}`).set(as(kemi)).expect(404);
    });

    it('shows an applicant the documents of the application under their email', async () => {
      const mine = await api().get(base).set(as(bola)).expect(200);
      expect(mine.body.data.documents.map((d: { file_id: string }) => d.file_id)).toEqual([
        applicationDoc,
      ]);
      await api().get(`${base}/${applicationDoc}`).set(as(bola)).expect(200);
      await api().get(`${base}/${studentDoc}`).set(as(bola)).expect(404);
    });

    it('keeps trainers and tutors out, and submitting and deciding to admins', async () => {
      await api().get(base).set(as(tutor)).expect(403);
      await api().get(`${base}/${studentDoc}`).set(as(tutor)).expect(403);
      await api().post(base).set(as(tutor)).send({ file_id: studentDoc }).expect(403);
      await api().post(base).set(as(kemi)).send({ file_id: studentDoc }).expect(403);
      await api()
        .put(`${base}/${studentDoc}/decision`)
        .set(as(kemi))
        .send({ decision: 'verified' })
        .expect(403);
    });

    it('lets an admin see everything and filter it', async () => {
      const all = await api().get(base).set(as(admin)).expect(200);
      expect(all.body.data.total).toBe(2);
      const review = await api()
        .get(`${base}?verification_status=needs_review&status=COMPLETED&page_size=1`)
        .set(as(admin))
        .expect(200);
      expect(review.body.data).toMatchObject({ total: 2, total_pages: 2, has_next: true });
      // `limit`, as every other list calls it.
      const limited = await api().get(`${base}?limit=1`).set(as(admin)).expect(200);
      expect(limited.body.data).toMatchObject({ page_size: 1, total: 2, has_next: true });
      const none = await api()
        .get(`${base}?verification_status=verified`)
        .set(as(admin))
        .expect(200);
      expect(none.body.data.total).toBe(0);
    });
  });

  describe('an admin’s decision', () => {
    it('overrides the check, and still stands after the document is read again', async () => {
      const first = await submit(studentDoc, 'passport');
      reads({ fullName: 'Chidi Okeke' });
      await runner.run(first.task_id, true);
      expect((await result(admin, studentDoc)).verification_status).toBe('rejected');

      const decided = await api()
        .put(`${base}/${studentDoc}/decision`)
        .set(as(admin))
        .send({ decision: 'verified', note: 'Seen the original; <b>married name</b>.' })
        .expect(200);
      expect(decided.body.data).toMatchObject({
        verification_status: 'verified',
        automatic_status: 'rejected',
        decision: { status: 'verified', decided_by: admin.id },
      });
      expect(decided.body.data.decision.note).not.toContain('<b>');
      const filtered = await api().get(`${base}?verification_status=verified`).set(as(admin));
      expect(filtered.body.data.total).toBe(1);

      const again = await submit(studentDoc);
      reads({ fullName: 'Chidi Okeke' });
      await runner.run(again.task_id, true);
      const after = await result(kemi, studentDoc);
      expect(after).toMatchObject({
        verification_status: 'verified',
        automatic_status: 'rejected',
        decision: { status: 'verified' },
      });
    });

    it('can be given for a document that was never read, and changed', async () => {
      const decided = await api()
        .put(`${base}/${applicationDoc}/decision`)
        .set(as(admin))
        .send({ decision: 'rejected' })
        .expect(200);
      expect(decided.body.data).toMatchObject({
        status: 'COMPLETED',
        verification_status: 'rejected',
        automatic_status: null,
      });
      const changed = await api()
        .put(`${base}/${applicationDoc}/decision`)
        .set(as(admin))
        .send({ decision: 'needs_review' })
        .expect(200);
      expect(changed.body.data.verification_status).toBe('needs_review');

      await api()
        .put(`${base}/${applicationDoc}/decision`)
        .set(as(admin))
        .send({ decision: 'approved' })
        .expect(400);
    });
  });
});
