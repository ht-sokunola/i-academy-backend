import { GenerationError } from './question-generator';

/** Ten minutes: a long set from a reasoning model can take several. */
export const REQUEST_TIMEOUT_MS = 10 * 60_000;

/**
 * POSTs JSON to a model provider and returns the parsed reply. Failures become
 * `GenerationError`s that say whether trying again can help: a bad key or a rejected request
 * cannot, a rate limit, a timeout or a provider fault can. Reply bodies are never put in the
 * error, since they can echo the request.
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new GenerationError('The question service could not be reached.', true);
  }
  if (response.status === 429) {
    throw new GenerationError('The question service is rate limited.', true);
  }
  if (response.status >= 500) {
    throw new GenerationError(`The question service failed (${response.status}).`, true);
  }
  if (!response.ok) {
    throw new GenerationError(
      `The question service rejected the request (${response.status}).`,
      false,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new GenerationError('The question service sent an unreadable reply.', true);
  }
}
