import { readableType } from './documents.service';
import type { DocumentReading, DocumentToRead } from './reader/document-reader';
import { FakeDocumentReader } from './reader/fake-document-reader';
import { OcrDocumentReader } from './reader/ocr-document-reader';
import { assess, nameTokens } from './verification-rules';

const pdf: DocumentToRead = {
  bytes: Buffer.from('%PDF-1.7 sample'),
  contentType: 'application/pdf',
  fileName: 'Ada_Obi_passport.pdf',
  expectedType: 'Passport',
};

const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

const passport = {
  documentType: 'PASSPORT',
  fields: {
    fullName: 'OBI, Ada  Ngozi',
    dateOfBirth: '1998-04-12',
    documentNumber: 'A01234567',
    issueDate: '2024-02-01',
    expiryDate: '2029-02-31',
    issuingAuthority: 'Nigeria Immigration Service',
  },
  checks: { mrzValid: true },
};

describe('document readers', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const realFetch = global.fetch;
  const reader = new OcrDocumentReader({ url: 'https://ocr.test/v1/ocr/', apiKey: 'test-key' });
  /** What the service answers, by function. */
  let answers: Record<string, unknown>;
  const called = () => fetchMock.mock.calls.map(([url]) => url.split('/').pop());
  const form = (call: number) => fetchMock.mock.calls[call][1].body as FormData;

  beforeEach(() => {
    answers = {
      DOCUMENT_CLASSIFICATION: { label: 'passport', confidence: 0.934 },
      ID_VERIFICATION: passport,
    };
    fetchMock.mockReset();
    fetchMock.mockImplementation((url) =>
      Promise.resolve(reply(200, { result: answers[url.split('/').pop() as string] })),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('has an identity document read by the identity check, dropping a date that is not real', async () => {
    expect(await reader.read(pdf)).toEqual({
      documentType: 'passport',
      confidence: 0.93,
      legible: true,
      signed: null,
      fullName: 'OBI, Ada Ngozi',
      dateOfBirth: '1998-04-12',
      documentNumber: 'A01234567',
      issuingBody: 'Nigeria Immigration Service',
      issueDate: '2024-02-01',
      expiryDate: null,
    });
    expect(called()).toEqual(['DOCUMENT_CLASSIFICATION', 'ID_VERIFICATION']);
  });

  it('sends the key in a header and nothing that names the person', async () => {
    await reader.read(pdf);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ocr.test/v1/ocr/DOCUMENT_CLASSIFICATION');
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe('test-key');
    expect(init.redirect).toBe('error');
    for (const call of [0, 1]) {
      const file = form(call).get('file') as File;
      expect(file.name).toBe('document.pdf');
      expect(file.type).toBe('application/pdf');
      expect(Buffer.from(await file.arrayBuffer())).toEqual(pdf.bytes);
      expect(form(call).get('args')).not.toMatch(/ada|obi/i);
    }
  });

  it('asks for a person when a passport’s machine-readable lines do not add up', async () => {
    answers.ID_VERIFICATION = { ...passport, checks: { mrzValid: false } };
    expect((await reader.read(pdf)).confidence).toBe(0.5);
  });

  it('says so when something else was sent in place of an ID', async () => {
    answers.DOCUMENT_CLASSIFICATION = { label: 'curriculum_vitae', confidence: 0.9 };
    answers.ID_VERIFICATION = { documentType: 'AUTO', fields: {}, checks: {} };
    const reading = await reader.read(pdf);
    expect(reading).toMatchObject({ documentType: 'curriculum_vitae', legible: false });
  });

  it('checks a form for its signature and reads its printed details', async () => {
    answers = {
      DOCUMENT_CLASSIFICATION: { label: 'code_of_conduct', confidence: 0.88 },
      FORM_DATA_EXTRACTION: { full_name: 'Ada Obi', issue_date: '12/04/2026' },
      SIGNING: { fullyExecuted: false, blocks: [{ signed: true }, { signed: false }] },
    };
    const form = { ...pdf, expectedType: 'code_of_conduct' };
    expect(await reader.read(form)).toMatchObject({
      documentType: 'code_of_conduct',
      fullName: 'Ada Obi',
      issueDate: null,
      signed: false,
    });
    answers.SIGNING = { fullyExecuted: false, blocks: [] };
    expect((await reader.read(form)).signed).toBeNull();
    answers.SIGNING = { fullyExecuted: true, blocks: [] };
    expect((await reader.read(form)).signed).toBe(true);
  });

  it('still reads a certificate when the details function is refused, and leaves signing alone', async () => {
    answers.DOCUMENT_CLASSIFICATION = { label: 'unknown', confidence: 0.2 };
    fetchMock.mockImplementation((url) =>
      Promise.resolve(
        url.endsWith('FORM_DATA_EXTRACTION')
          ? reply(403, { error: { code: 'FORBIDDEN' } })
          : reply(200, { result: answers.DOCUMENT_CLASSIFICATION }),
      ),
    );
    expect(await reader.read({ ...pdf, expectedType: 'degree_certificate' })).toMatchObject({
      documentType: null,
      fullName: null,
      legible: false,
      signed: null,
    });
    expect(called()).toEqual(['DOCUMENT_CLASSIFICATION', 'FORM_DATA_EXTRACTION']);
  });

  it('sorts failures into final and worth another try, without echoing the reply', async () => {
    const fails = async (answer: Response | Error) => {
      if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer);
      else fetchMock.mockResolvedValueOnce(answer);
      return (await reader.read(pdf).catch((err: unknown) => err)) as {
        message: string;
        retryable: boolean;
      };
    };
    const secret = { error: { code: 'X', message: 'Ada Obi A01234567' } };
    expect(await fails(reply(401, secret))).toMatchObject({ retryable: false });
    expect(await fails(reply(400, secret))).toMatchObject({ retryable: false });
    expect(await fails(reply(503, secret))).toMatchObject({ retryable: true });
    expect(await fails(reply(400, { error: { retryable: true } }))).toMatchObject({
      retryable: true,
    });
    expect(await fails(reply(200, { result: { label: 4 } }))).toMatchObject({ retryable: true });
    const unreachable = await fails(new Error('connect to Ada Obi failed'));
    expect(unreachable.retryable).toBe(true);
    expect((await fails(reply(503, secret))).message + unreachable.message).not.toMatch(/Ada/);
  });

  it('sends nothing anywhere until the service is set up', async () => {
    await expect(new OcrDocumentReader({ url: '', apiKey: '' }).read(pdf)).rejects.toMatchObject({
      retryable: false,
      message: 'The OCR service is not set up.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never lets the fake reader produce a verified document', async () => {
    const reading = await new FakeDocumentReader().read(pdf);
    expect(reading.documentType).toBe('passport');
    const outcome = assess(
      reading,
      { firstName: 'Ada', lastName: 'Obi', dateOfBirth: null },
      'passport',
      '2027-01-20',
    );
    expect(outcome.outcome).toBe('needs_review');
  });
});

describe('verification rules', () => {
  const ada = { firstName: 'Ada', lastName: 'Obi', dateOfBirth: '1998-04-12' };
  const reading = (overrides: Partial<DocumentReading> = {}): DocumentReading => ({
    documentType: 'passport',
    confidence: 0.93,
    legible: true,
    signed: null,
    fullName: 'OBI, Ada Ngozi',
    dateOfBirth: '1998-04-12',
    documentNumber: 'A01234567',
    issuingBody: 'Nigeria Immigration Service',
    issueDate: '2024-02-01',
    expiryDate: '2029-01-31',
    ...overrides,
  });
  const codes = (r: DocumentReading, expected: string | null = 'Passport', subject = ada) => {
    const result = assess(r, subject, expected, '2027-01-20');
    return [result.outcome, ...result.reasons.map((reason) => reason.code)];
  };

  it('verifies a document with nothing against it, whatever the order or accents of the name', () => {
    expect(codes(reading())).toEqual(['verified']);
    expect(codes(reading({ fullName: 'Adá  OBI' }))).toEqual(['verified']);
    expect(nameTokens("Chukwu-Emeka O'Neil J.")).toEqual(['chukwu', 'emeka', 'neil']);
  });

  it('rejects another person’s, an expired or the wrong kind of document', () => {
    expect(codes(reading({ fullName: 'Bola Ade' }))).toEqual(['rejected', 'name_mismatch']);
    expect(codes(reading({ expiryDate: '2027-01-19' }))).toEqual(['rejected', 'expired']);
    expect(codes(reading({ expiryDate: '2027-01-20' }))).toEqual(['verified']);
    expect(codes(reading({ documentType: 'national_id' }))).toEqual(['rejected', 'type_mismatch']);
    // Nothing was asked for, so the kind is not held against it.
    expect(codes(reading({ documentType: 'national_id' }), null)).toEqual(['verified']);
  });

  it('asks for a person when the rules cannot settle it', () => {
    expect(codes(reading({ fullName: 'Ada Okafor' }))).toEqual(['needs_review', 'name_partial']);
    expect(codes(reading({ fullName: null }))).toEqual(['needs_review', 'name_not_found']);
    expect(codes(reading({ confidence: 0.5 }))).toEqual(['needs_review', 'low_confidence']);
    expect(codes(reading({ legible: false }))).toEqual(['needs_review', 'illegible']);
    expect(codes(reading({ documentType: null }))).toEqual(['needs_review', 'type_unknown']);
    expect(codes(reading({ dateOfBirth: '1999-04-12' }))).toEqual([
      'needs_review',
      'date_of_birth_mismatch',
    ]);
    expect(codes(reading({ issueDate: '2027-06-01' }))).toEqual([
      'needs_review',
      'issue_date_in_future',
    ]);
    expect(
      codes(reading({ documentType: 'code_of_conduct', signed: false }), 'code_of_conduct'),
    ).toEqual(['needs_review', 'not_signed']);
  });

  it('puts rejections first and never quotes what was read', () => {
    const result = assess(
      reading({ fullName: 'Bola Ade', confidence: 0.2 }),
      ada,
      'passport',
      '2027-01-20',
    );
    expect(result.reasons.map((reason) => reason.code)).toEqual([
      'name_mismatch',
      'low_confidence',
    ]);
    expect(JSON.stringify(result.reasons)).not.toContain('Bola');
  });

  it('knows which files can be sent to a reader', () => {
    expect(readableType('application/pdf', 'a.bin')).toBe('application/pdf');
    expect(readableType(null, 'scan.JPEG')).toBe('image/jpeg');
    expect(readableType('image/gif', 'a.gif')).toBeNull();
    expect(readableType('application/msword', 'a.pdf')).toBeNull();
  });
});
