import { postJson } from '../../assessments/generator/http';
import { GenerationError } from '../../assessments/generator/question-generator';
import { DocumentReadError } from './document-reader';

/**
 * POSTs JSON to a model provider through the service's one HTTP helper, and re-words its
 * failures for documents. Nothing from the request or the reply reaches the error.
 */
export async function postToReader(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  try {
    return await postJson(url, headers, body);
  } catch (err) {
    const retryable = err instanceof GenerationError ? err.retryable : true;
    throw new DocumentReadError(
      retryable
        ? 'The document reader could not be reached or is busy.'
        : 'The document reader rejected the request.',
      retryable,
    );
  }
}
