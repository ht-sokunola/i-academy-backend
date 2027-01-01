import Anthropic from '@anthropic-ai/sdk';
import { AiBusyError } from './ai-caller';
import { AiConnection } from './ai-connection';
import type { AiSettings } from './ai-provider.types';
import { anthropicBusy } from './anthropic-errors';
import { azureOrigin } from './azure-endpoint';

describe('azureOrigin', () => {
  it('keeps the origin of an Azure OpenAI address', () => {
    expect(azureOrigin(' https://My-Res.openai.azure.com/openai/deployments/x?y=1 ')).toBe(
      'https://my-res.openai.azure.com',
    );
    expect(azureOrigin('https://res.services.ai.azure.com')).toBe(
      'https://res.services.ai.azure.com',
    );
  });

  it.each([
    'http://res.openai.azure.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://2130706433',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/.openai.azure.com',
    'https://openai.azure.com',
    'https://a.b.openai.azure.com',
    'https://evil.com/?x=.openai.azure.com',
    'https://evil.com#.openai.azure.com',
    'https://res.openai.azure.com.evil.com',
    'https://resopenai.azure.com',
    'https://res.openai.azure.com:8443',
    'https://user:pass@res.openai.azure.com',
    'https://res.openai.azure.com@evil.com',
    'https://res.openai.azure.com.',
    'file:///etc/passwd',
    'res.openai.azure.com',
    '',
  ])('refuses %s', (value) => {
    expect(azureOrigin(value)).toBeNull();
  });
});

describe('AiConnection', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const original = global.fetch;
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterAll(() => {
    global.fetch = original;
  });

  const settings = (overrides: Partial<AiSettings>): AiSettings => ({
    provider: 'google',
    apiKey: 'secret-key',
    model: 'some-model',
    fallbackModel: '',
    azure: {
      endpoint: 'https://res.openai.azure.com',
      deployment: 'dep',
      apiVersion: '2024-10-21',
    },
    ...overrides,
  });
  const check = (overrides: Partial<AiSettings>) => new AiConnection().check(settings(overrides));
  const answer = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status });

  it.each([
    [
      'google',
      'https://generativelanguage.googleapis.com/v1beta/models/some-model',
      'x-goog-api-key',
    ],
    ['anthropic', 'https://api.anthropic.com/v1/models/some-model', 'x-api-key'],
    ['openai', 'https://api.openai.com/v1/models/some-model', 'Authorization'],
    [
      'azure-openai',
      'https://res.openai.azure.com/openai/deployments/dep/chat/completions?api-version=2024-10-21',
      'api-key',
    ],
  ] as const)(
    'asks %s with the key in a header and follows no redirect',
    async (provider, url, header) => {
      fetchMock.mockResolvedValue(answer(200));
      await check({ provider });
      const [asked, init] = fetchMock.mock.calls[0];
      expect(asked).toBe(url);
      expect((init.headers as Record<string, string>)[header]).toContain('secret-key');
      expect(init.redirect).toBe('error');
    },
  );

  it('says which setting was refused, never quoting the key', async () => {
    for (const [status, about] of [
      [401, 'key'],
      [403, 'key'],
      [400, 'key'],
      [404, 'model'],
    ] as const) {
      fetchMock.mockResolvedValueOnce(answer(status, { error: 'secret-key is wrong' }));
      const err = await check({}).catch((e: unknown) => e as Error);
      expect(err).toMatchObject({ name: 'AiRefusedError', about });
      expect((err as Error).message).not.toContain('secret-key');
    }
    fetchMock.mockResolvedValueOnce(answer(200)).mockResolvedValueOnce(answer(404));
    await expect(check({ fallbackModel: 'spare' })).rejects.toMatchObject({ about: 'fallback' });
    fetchMock.mockResolvedValueOnce(answer(200, { lifecycle: 'retired' }));
    await expect(check({ provider: 'anthropic' })).rejects.toMatchObject({ about: 'model' });
  });

  it('cannot tell when the provider is busy or does not answer', async () => {
    fetchMock.mockResolvedValueOnce(answer(503));
    await expect(check({})).rejects.toBeInstanceOf(AiBusyError);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(check({})).rejects.toBeInstanceOf(AiBusyError);
  });

  it('calls nothing for the fake provider', async () => {
    await check({ provider: 'fake' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('anthropicBusy', () => {
  const failure = (status: number, headers: Record<string, string> = {}) =>
    Anthropic.APIError.generate(status, {}, 'x', new Headers(headers));

  it('tells a passing failure from a lasting one', () => {
    expect(anthropicBusy(failure(529, { 'retry-after': '7' }))).toMatchObject({
      retryAfterMs: 7_000,
      doNotRepeat: false,
    });
    expect(anthropicBusy(failure(429))).toBeInstanceOf(AiBusyError);
    expect(anthropicBusy(failure(500, { 'x-should-retry': 'false' }))).toMatchObject({
      doNotRepeat: true,
    });
    expect(anthropicBusy(new Anthropic.APIConnectionTimeoutError())).toMatchObject({
      timedOut: true,
    });
    expect(anthropicBusy(failure(401))).toBeNull();
    expect(anthropicBusy(new Error('bad json'))).toBeNull();
  });
});
