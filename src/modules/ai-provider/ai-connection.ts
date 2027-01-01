import { Injectable } from '@nestjs/common';
import { AiBusyError, isBusyStatus, retryAfterMs, unanswered } from './ai-caller';
import { AI_LABELS, type AiSettings, modelOf, withModel } from './ai-provider.types';

/** Inside the request limit of the routes that call this. */
const CHECK_TIMEOUT_MS = 15_000;

/** The provider answered and said no. `about` is which setting to look at. */
export class AiRefusedError extends Error {
  constructor(
    readonly about: 'key' | 'model' | 'fallback' | 'setup',
    message: string,
  ) {
    super(message);
    this.name = 'AiRefusedError';
  }
}

const modelRequest = (url: string, headers: Record<string, string>) => ({
  url,
  init: { headers } satisfies RequestInit,
});

/**
 * Google, Anthropic and OpenAI can be asked about one model, which checks the key and the name
 * without paying for a generation:
 * https://aistudio.google.com/api-reference/models
 * https://platform.claude.com/docs/en/api/models/retrieve
 * https://developers.openai.com/api/reference/resources/models/methods/retrieve
 * Azure has no such route for a deployment, so there a one-word answer is asked of it.
 */
function requestFor(ai: AiSettings): { url: string; init: RequestInit } {
  const model = encodeURIComponent(modelOf(ai));
  switch (ai.provider) {
    case 'google':
      return modelRequest(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        'x-goog-api-key': ai.apiKey,
      });
    case 'anthropic':
      return modelRequest(`https://api.anthropic.com/v1/models/${model}`, {
        'x-api-key': ai.apiKey,
        'anthropic-version': '2023-06-01',
      });
    case 'openai':
      return modelRequest(`https://api.openai.com/v1/models/${model}`, {
        Authorization: `Bearer ${ai.apiKey}`,
      });
    case 'azure-openai':
      return {
        url: `${ai.azure.endpoint.replace(/\/+$/, '')}/openai/deployments/${model}/chat/completions?api-version=${encodeURIComponent(ai.azure.apiVersion)}`,
        init: {
          method: 'POST',
          headers: { 'api-key': ai.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: [{ role: 'user', content: 'Reply with OK.' }] }),
        },
      };
    case 'fake':
      throw new Error('The fake provider has nothing to call.');
  }
}

/** Checks that a provider accepts a key and knows the models. */
@Injectable()
export class AiConnection {
  /** Throws `AiRefusedError` when something is wrong, `AiBusyError` when it cannot tell now. */
  async check(ai: AiSettings): Promise<void> {
    if (ai.provider === 'fake') return;
    await this.ask(ai, 'model');
    if (ai.fallbackModel) await this.ask(withModel(ai, ai.fallbackModel), 'fallback');
  }

  private async ask(ai: AiSettings, which: 'model' | 'fallback'): Promise<void> {
    const label = AI_LABELS[ai.provider];
    const azure = ai.provider === 'azure-openai';
    const { url, init } = requestFor(ai);
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        // The key must not follow a redirect to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS / 2),
      });
    } catch (err) {
      throw unanswered(err);
    }
    const { status } = response;
    if (isBusyStatus(status)) {
      throw new AiBusyError(String(status), { retryAfterMs: retryAfterMs(response.headers) });
    }
    const thing = azure ? 'deployment' : 'model';
    const unknown = () =>
      new AiRefusedError(which, `${label} has no ${thing} called "${modelOf(ai)}" for this key.`);
    if (status === 404) throw unknown();
    // Google answers 400 to a key it does not know.
    if (status === 401 || status === 403 || (status === 400 && !azure)) {
      throw new AiRefusedError('key', `${label} did not accept this API key.`);
    }
    if (!response.ok) {
      throw new AiRefusedError(
        'setup',
        azure
          ? 'Azure OpenAI refused the test request. Check the endpoint, deployment and API version.'
          : `${label} refused the test request.`,
      );
    }
    if (ai.provider === 'anthropic') {
      // A retired model is still listed, but every request naming it fails.
      const body = (await response.json().catch(() => null)) as { lifecycle?: string } | null;
      if (body?.lifecycle === 'retired') throw unknown();
    }
  }
}
