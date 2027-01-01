import { AiBusyError, isBusyStatus, retryAfterMs, unanswered } from '../../ai-provider/ai-caller';
import { GenerationError } from './question-generator';

/**
 * POSTs JSON to a model provider and returns the parsed reply. A rate limit, a timeout or a
 * provider fault becomes an `AiBusyError`, which `AiCaller` tries again; a bad key or a
 * rejected request becomes a final `GenerationError`. Reply bodies are never put in the error,
 * since they can echo the request.
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      // The key must not follow a redirect to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw unanswered(err);
  }
  if (isBusyStatus(response.status)) {
    throw new AiBusyError(String(response.status), {
      retryAfterMs: retryAfterMs(response.headers),
    });
  }
  if (!response.ok) {
    throw new GenerationError(
      `The question service rejected the request (${response.status}).`,
      false,
    );
  }
  try {
    return await response.json();
  } catch (err) {
    // The time limit covers the body too.
    if ((err as Error | undefined)?.name === 'TimeoutError') throw unanswered(err);
    throw new GenerationError('The question service sent an unreadable reply.', true);
  }
}
