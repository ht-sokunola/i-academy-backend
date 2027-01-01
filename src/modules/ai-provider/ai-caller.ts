import { Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AiSettings, modelOf, withModel } from './ai-provider.types';

/**
 * The provider did not do the work for a reason that passes: a rate limit, an overload, a fault
 * on its side, a timeout, or no connection. Its own words are never in here.
 */
export class AiBusyError extends Error {
  /** For callers that only ask whether trying again can help. */
  readonly retryable = true;
  /** The request ran out of time, so the same model would probably be as slow again. */
  readonly timedOut: boolean;
  /** How long the provider asked us to wait. */
  readonly retryAfterMs: number;
  /** The provider said not to send this again. */
  readonly doNotRepeat: boolean;

  constructor(
    /** For the log: an HTTP status or "timeout", never the reply. */
    override readonly cause: string,
    options: { timedOut?: boolean; retryAfterMs?: number; doNotRepeat?: boolean } = {},
  ) {
    super('The AI service is busy or could not be reached.');
    this.name = 'AiBusyError';
    this.timedOut = options.timedOut ?? false;
    this.retryAfterMs = options.retryAfterMs ?? 0;
    this.doNotRepeat = options.doNotRepeat ?? false;
  }
}

/** What people read when every try failed. */
export const AI_BUSY_MESSAGE =
  'The AI service is busy right now. Please try again in a few minutes. If it keeps happening, ask the super admin to check the AI provider in Settings.';

/** A rate limit, a request timeout, or a fault on the provider's side (529 is Anthropic's "overloaded"). */
export const isBusyStatus = (status: number): boolean =>
  status === 429 || status === 408 || status >= 500;

/** `retry-after` in milliseconds; 0 when absent or given as a date. */
export const retryAfterMs = (headers: Headers | undefined): number => {
  const seconds = Number(headers?.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
};

/** Turns a `fetch` that never answered into an `AiBusyError`, telling a timeout apart. */
export function unanswered(err: unknown): AiBusyError {
  const { name, cause } = (err ?? {}) as { name?: string; cause?: { code?: string } };
  const timedOut = name === 'TimeoutError' || cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
  return new AiBusyError(timedOut ? 'timeout' : 'no connection', { timedOut });
}

export interface AiCallLimits {
  /** The longest one request may take. */
  requestMs: number;
  /** The longest the whole call may take: every try, every wait and the fallback model. */
  totalMs: number;
}

/** Waits before the second, third and fourth try of the chosen model. */
const MODEL_WAITS_MS = [5_000, 15_000, 30_000];
/** Waits before the second try of the fallback model. */
const FALLBACK_WAITS_MS = [5_000];
/** A provider asking for longer than this is not worth holding a job for. */
const MAX_WAIT_MS = 60_000;
/** With less than this left there is no point in starting another request. */
const MIN_REQUEST_MS = 20_000;

/**
 * Calls a provider, riding out a short overload: a few tries of the chosen model with growing
 * waits, then the fallback model if one is set. This is the only layer that retries an
 * overload. When it gives up, its callers report a failure the queue does not retry, so the
 * tries here are not multiplied by the job's own attempts.
 */
@Injectable()
export class AiCaller {
  private readonly logger = new Logger(AiCaller.name);

  async run<T>(
    ai: AiSettings,
    limits: AiCallLimits,
    call: (ai: AiSettings, timeoutMs: number) => Promise<T>,
  ): Promise<T> {
    const deadline = this.now() + limits.totalMs;
    const plans = [{ ai, waits: MODEL_WAITS_MS }];
    if (ai.fallbackModel && ai.fallbackModel !== modelOf(ai)) {
      plans.push({ ai: withModel(ai, ai.fallbackModel), waits: FALLBACK_WAITS_MS });
    }

    let last: AiBusyError | undefined;
    for (const [index, plan] of plans.entries()) {
      const another = index < plans.length - 1;
      for (let tries = 0; ; tries++) {
        const left = deadline - this.now();
        if (last && left < MIN_REQUEST_MS) throw last;
        try {
          return await call(plan.ai, Math.min(limits.requestMs, left));
        } catch (err) {
          if (!(err instanceof AiBusyError)) throw err;
          last = err;
        }
        this.logger.warn(
          { provider: ai.provider, model: modelOf(plan.ai), cause: last.cause, tries: tries + 1 },
          'AI provider is busy',
        );
        if (last.doNotRepeat || (last.timedOut && another)) break;
        if (tries >= plan.waits.length || last.retryAfterMs > MAX_WAIT_MS) break;
        // Up to a fifth longer, so jobs that failed together do not all come back together.
        const wait = Math.max(plan.waits[tries], last.retryAfterMs) * (1 + Math.random() / 5);
        if (this.now() + wait + MIN_REQUEST_MS > deadline) break;
        await this.pause(wait);
      }
    }
    throw last as AiBusyError;
  }

  /** Both replaced in tests. */
  protected now(): number {
    return Date.now();
  }
  protected async pause(ms: number): Promise<void> {
    await sleep(ms);
  }
}
