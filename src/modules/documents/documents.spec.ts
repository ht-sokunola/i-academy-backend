import type { AiSettings } from '../ai-provider/ai-provider.types';
import { readableType } from './documents.service';
import { ClaudeDocumentReader } from './reader/claude-document-reader';
import {
  DocumentReadError,
  type DocumentReading,
  type DocumentToRead,
  parseReading,
  userPrompt,
} from './reader/document-reader';
import { FakeDocumentReader } from './reader/fake-document-reader';
import { GoogleDocumentReader } from './reader/google-document-reader';
import { OpenAiDocumentReader } from './reader/openai-document-reader';
import { assess, nameTokens } from './verification-rules';

const PDF = Buffer.from('%PDF-1.7 sample');
const pdf: DocumentToRead = {
  bytes: PDF,
  contentType: 'application/pdf',
  fileName: 'Ada_Obi_passport.pdf',
  expectedType: 'Passport',
};
const png: DocumentToRead = { ...pdf, bytes: Buffer.from('png'), contentType: 'image/png' };

const found = {
  document_type: 'passport',
  confidence: 0.93,
  legible: true,
  signed: null,
  full_name: 'OBI, Ada Ngozi',
  date_of_birth: '1998-04-12',
  document_number: 'A01234567',
  issuing_body: 'Nigeria Immigration Service',
  issue_date: '2024-02-01',
  expiry_date: '2029-01-31',
};

const configFor = (ai: Record<string, unknown>) => ai as unknown as AiSettings;
const TIMEOUT_MS = 1_000;

const reply = (status: number, body: unknown) =>
  ({
    ok: status < 400,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(body),
  }) as Response;

type Sent = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('document readers', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const sent = (): Sent => JSON.parse(fetchMock.mock.calls[0][1].body as string) as Sent;
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('reads a reply into a reading and drops anything that is not what it should be', () => {
    const reading = parseReading(
      JSON.stringify({
        ...found,
        document_type: 'Other',
        confidence: 1.4,
        date_of_birth: '12/04/1998',
        expiry_date: '2029-02-31',
        document_number: 42,
      }),
    );
    expect(reading).toMatchObject({
      documentType: null,
      confidence: 1,
      dateOfBirth: null,
      expiryDate: null,
      documentNumber: null,
      fullName: 'OBI, Ada Ngozi',
    });
    expect(() => parseReading('not json')).toThrow(DocumentReadError);
    expect(() => parseReading('{"fields": {}}')).toThrow(DocumentReadError);
  });

  it('tells the reader what was asked for without naming the person', () => {
    const prompt = userPrompt(pdf);
    expect(prompt).toContain('The person was asked to upload: passport.');
    expect(prompt).not.toContain('Ada');
  });

  it('sends Gemini the file inline, with the key in a header', async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(found) }] } },
        ],
      }),
    );
    const reader = new GoogleDocumentReader(
      configFor({ provider: 'google', apiKey: 'test-key', model: 'gemini-test' }),
      TIMEOUT_MS,
    );

    const reading = await reader.read(pdf);

    expect(reading).toMatchObject({ documentType: 'passport', expiryDate: '2029-01-31' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/models/gemini-test:generateContent');
    expect(url).not.toContain('test-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = sent();
    expect(body.contents[0].parts[0].inline_data).toEqual({
      mime_type: 'application/pdf',
      data: PDF.toString('base64'),
    });
    expect(body.generationConfig.responseFormat.text.mimeType).toBe('APPLICATION_JSON');
    expect(body.generationConfig.responseFormat.text.schema.required).toContain('expiry_date');
  });

  it('treats a blocked Gemini prompt as final and an empty answer as worth another try', async () => {
    const reader = new GoogleDocumentReader(
      configFor({ provider: 'google', apiKey: 'k', model: 'm' }),
      TIMEOUT_MS,
    );
    fetchMock.mockResolvedValueOnce(reply(200, { promptFeedback: { blockReason: 'SAFETY' } }));
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: false });
    fetchMock.mockResolvedValueOnce(reply(200, { candidates: [{ finishReason: 'OTHER' }] }));
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: true });
  });

  it('sends OpenAI a PDF as a file and an image as an image, unstored, with a strict schema', async () => {
    const ok = reply(200, {
      status: 'completed',
      output: [
        { type: 'reasoning' },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(found) }] },
      ],
    });
    fetchMock.mockResolvedValue(ok);
    const reader = new OpenAiDocumentReader(
      configFor({ provider: 'openai', apiKey: 'test-key', model: 'gpt-test', azure: {} }),
      TIMEOUT_MS,
    );

    expect(await reader.read(pdf)).toMatchObject({ documentNumber: 'A01234567' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    const body = sent();
    expect(body.model).toBe('gpt-test');
    expect(body.store).toBe(false);
    expect(body.text.format).toMatchObject({ type: 'json_schema', strict: true });
    expect(body.input[0].content[0]).toEqual({
      type: 'input_file',
      filename: 'document.pdf',
      file_data: `data:application/pdf;base64,${PDF.toString('base64')}`,
    });
    // The upload's own name carries the person's name; it is not sent.
    expect(init.body as string).not.toContain('Ada_Obi');

    fetchMock.mockClear();
    await reader.read(png);
    expect(sent().input[0].content[0]).toEqual({
      type: 'input_image',
      image_url: `data:image/png;base64,${png.bytes.toString('base64')}`,
    });
  });

  it('calls Azure OpenAI on the resource, with the deployment as the model', async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        status: 'completed',
        output: [
          { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(found) }] },
        ],
      }),
    );
    const reader = new OpenAiDocumentReader(
      configFor({
        provider: 'azure-openai',
        apiKey: 'azure-key',
        model: '',
        azure: {
          endpoint: 'https://academy.openai.azure.com/',
          deployment: 'docs',
          apiVersion: '2024-10-21',
        },
      }),
      TIMEOUT_MS,
    );

    await reader.read(pdf);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://academy.openai.azure.com/openai/v1/responses');
    expect((init.headers as Record<string, string>)['api-key']).toBe('azure-key');
    expect(sent().model).toBe('docs');
    expect(reader.name).toBe('azure-openai');
  });

  it('sorts OpenAI failures into final and worth another try, without echoing the reply', async () => {
    const reader = new OpenAiDocumentReader(
      configFor({ provider: 'openai', apiKey: 'k', model: 'm', azure: {} }),
      TIMEOUT_MS,
    );
    fetchMock.mockResolvedValueOnce(reply(401, { error: { message: 'bad key sk-secret' } }));
    const rejected = await reader.read(pdf).catch((err: unknown) => err as DocumentReadError);
    expect(rejected).toMatchObject({ retryable: false });
    expect((rejected as DocumentReadError).message).not.toContain('sk-secret');

    fetchMock.mockResolvedValueOnce(reply(429, {}));
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: true });
    fetchMock.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(
      reply(200, {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }],
      }),
    );
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: false });
    fetchMock.mockResolvedValueOnce(
      reply(200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
    );
    await expect(reader.read(pdf)).rejects.toMatchObject({ retryable: false });
  });

  describe('Claude', () => {
    const message = (overrides: Record<string, unknown> = {}) =>
      new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-test',
          content: [{ type: 'text', text: JSON.stringify(found) }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
          ...overrides,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const reader = () =>
      new ClaudeDocumentReader(
        configFor({ provider: 'anthropic', apiKey: 'test-key', model: 'claude-test' }),
        TIMEOUT_MS,
      );
    /** The SDK may hand `fetch` a Request or a URL with init; read the body either way. */
    const claudeBody = async (): Promise<Sent> => {
      const [input, init] = fetchMock.mock.calls[0] as unknown as [Request | string, RequestInit];
      const raw = init?.body ?? (await (input as Request).text());
      return JSON.parse(raw as string) as Sent;
    };

    it('sends a PDF as a document block and an image as an image block, before the question', async () => {
      fetchMock.mockResolvedValue(message());
      expect(await reader().read(pdf)).toMatchObject({
        documentType: 'passport',
        confidence: 0.93,
      });
      const body = await claudeBody();
      expect(body.model).toBe('claude-test');
      expect(body.messages[0].content[0]).toEqual({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: PDF.toString('base64') },
      });
      expect(body.messages[0].content[1].type).toBe('text');
      expect(body.output_config.format.type).toBe('json_schema');

      fetchMock.mockReset();
      fetchMock.mockResolvedValue(message());
      await reader().read(png);
      expect((await claudeBody()).messages[0].content[0]).toMatchObject({
        type: 'image',
        source: { type: 'base64', media_type: 'image/png' },
      });
    });

    it('treats a refusal and a rejected key as final', async () => {
      fetchMock.mockResolvedValueOnce(message({ stop_reason: 'refusal', content: [] }));
      await expect(reader().read(pdf)).rejects.toMatchObject({ retryable: false });
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'x' } }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      );
      await expect(reader().read(pdf)).rejects.toMatchObject({ retryable: false });
    });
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
