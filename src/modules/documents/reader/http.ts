import { AiBusyError } from '../../ai-provider/ai-caller';
import { postJson } from '../../assessments/generator/http';
import { GenerationError } from '../../assessments/generator/question-generator';
import { DocumentReadError } from './document-reader';

/**
 * POSTs JSON to a model provider through the service's one HTTP helper, and re-words its
 * failures for documents. "Busy" passes through for `AiCaller` to try again. Nothing from the
 * request or the reply reaches the error.
 */
export async function postToReader(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<unknown> {
  try {
    return await postJson(url, headers, body, timeoutMs);
  } catch (err) {
    if (err instanceof AiBusyError) throw err;
    const retryable = err instanceof GenerationError ? err.retryable : true;
    throw new DocumentReadError(
      retryable
        ? 'The document reader sent an unreadable reply.'
        : 'The document reader rejected the request.',
      retryable,
    );
  }
}
