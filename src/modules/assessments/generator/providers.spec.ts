import type { AiSettings } from '../../ai-provider/ai-provider.types';
import { GoogleQuestionGenerator } from './google-question-generator';
import { OpenAiQuestionGenerator } from './openai-question-generator';
import { readQuestions } from './prompt';
import { GenerationError, type GenerationSpec } from './question-generator';

const spec: GenerationSpec = {
  courseType: 'network_engineer',
  difficulty: 'intermediate',
  questionType: 'multiple_choice',
  numQuestions: 2,
  candidateLevel: null,
  focusAreas: [],
  variant: 'application',
  trackName: null,
  syllabusTitles: [],
  section: null,
  topics: [],
  offset: 0,
};

const questions = {
  questions: [1, 2].map((n) => ({
    type: 'multiple_choice',
    question: `Question ${n}?`,
    options: ['A', 'B', 'C', 'D'],
    correct_option_indexes: [1],
    accepted_answers: [],
    explanation: 'Because.',
    difficulty: 'intermediate',
    topic: 'Routing',
  })),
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

describe('question providers', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('reads a JSON reply and rejects one with the wrong shape', () => {
    expect(readQuestions(JSON.stringify(questions))).toHaveLength(2);
    expect(() => readQuestions('{"items": []}')).toThrow(GenerationError);
    expect(() => readQuestions('not json')).toThrow(GenerationError);
  });

  it('asks Gemini with the key in a header and returns checked questions', async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(questions) }] } },
        ],
      }),
    );
    const generator = new GoogleQuestionGenerator(
      configFor({ provider: 'google', apiKey: 'test-key', model: 'gemini-test' }),
      TIMEOUT_MS,
    );

    const result = await generator.generate(spec);

    expect(result).toHaveLength(2);
    expect(result[0]?.correctAnswer).toBe('B');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/models/gemini-test:generateContent');
    expect(url).not.toContain('test-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
  });

  it('asks OpenAI with a bearer key and a strict schema', async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(questions) } }],
      }),
    );
    const generator = new OpenAiQuestionGenerator(
      configFor({ provider: 'openai', apiKey: 'test-key', model: 'gpt-test', azure: {} }),
      TIMEOUT_MS,
    );

    expect(await generator.generate(spec)).toHaveLength(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    const body = JSON.parse(init.body as string) as {
      model: string;
      response_format: { json_schema: { strict: boolean } };
    };
    expect(body.model).toBe('gpt-test');
    expect(body.response_format.json_schema.strict).toBe(true);
  });

  it('asks Azure OpenAI by deployment with an api-key header and no model in the body', async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(questions) } }],
      }),
    );
    const generator = new OpenAiQuestionGenerator(
      configFor({
        provider: 'azure-openai',
        apiKey: 'test-key',
        model: '',
        azure: {
          endpoint: 'https://example.openai.azure.com/',
          deployment: 'questions',
          apiVersion: '2024-10-21',
        },
      }),
      TIMEOUT_MS,
    );

    await generator.generate(spec);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://example.openai.azure.com/openai/deployments/questions/chat/completions?api-version=2024-10-21',
    );
    expect((init.headers as Record<string, string>)['api-key']).toBe('test-key');
    expect(JSON.parse(init.body as string)).not.toHaveProperty('model');
  });

  it.each([
    [401, false],
    [404, false],
    [429, true],
    [503, true],
  ])('maps HTTP %i to retryable=%s', async (status, retryable) => {
    fetchMock.mockResolvedValue(reply(status, {}));
    const generator = new GoogleQuestionGenerator(
      configFor({ provider: 'google', apiKey: 'k', model: 'm' }),
      TIMEOUT_MS,
    );
    await expect(generator.generate(spec)).rejects.toMatchObject({ retryable });
  });

  it('treats an unreachable provider as retryable', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const generator = new GoogleQuestionGenerator(
      configFor({ provider: 'google', apiKey: 'k', model: 'm' }),
      TIMEOUT_MS,
    );
    await expect(generator.generate(spec)).rejects.toMatchObject({ retryable: true });
  });
});
