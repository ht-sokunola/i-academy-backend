import Anthropic from '@anthropic-ai/sdk';
import { AiBusyError, isBusyStatus, retryAfterMs } from './ai-caller';

/** The SDK's error as an `AiBusyError`, or null when the failure is not a passing one. */
export function anthropicBusy(err: unknown): AiBusyError | null {
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new AiBusyError('timeout', { timedOut: true });
  }
  if (err instanceof Anthropic.APIConnectionError) return new AiBusyError('no connection');
  if (err instanceof Anthropic.APIError) {
    const { status, headers } = err as { status?: number; headers?: Headers };
    if (!status || !isBusyStatus(status)) return null;
    return new AiBusyError(String(status), {
      retryAfterMs: retryAfterMs(headers),
      doNotRepeat: headers?.get('x-should-retry') === 'false',
    });
  }
  return null;
}
