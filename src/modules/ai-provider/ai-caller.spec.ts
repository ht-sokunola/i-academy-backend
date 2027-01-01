import { AiBusyError, AiCaller, type AiCallLimits } from './ai-caller';
import type { AiSettings } from './ai-provider.types';

const google: AiSettings = {
  provider: 'google',
  apiKey: 'k',
  model: 'main',
  fallbackModel: '',
  azure: { endpoint: '', deployment: '', apiVersion: '' },
};
const LIMITS: AiCallLimits = { requestMs: 290_000, totalMs: 720_000 };

/** Time moves only when a request or a wait says so. */
class TestCaller extends AiCaller {
  time = 0;
  readonly waits: number[] = [];
  protected override now() {
    return this.time;
  }
  protected override pause(ms: number) {
    this.waits.push(ms);
    this.time += ms;
    return Promise.resolve();
  }
}

describe('AiCaller', () => {
  let caller: TestCaller;
  let asked: string[];
  beforeEach(() => {
    caller = new TestCaller();
    asked = [];
  });

  /** Fails with these in turn, then answers. */
  const run = (ai: AiSettings, failures: Error[], limits = LIMITS, tookMs = 0) =>
    caller.run(ai, limits, (used, timeoutMs) => {
      asked.push(used.provider === 'azure-openai' ? used.azure.deployment : used.model);
      caller.time += Math.min(tookMs, timeoutMs);
      const failure = failures.shift();
      return failure ? Promise.reject(failure) : Promise.resolve('done');
    });
  const busy = (n: number) => Array.from({ length: n }, () => new AiBusyError('503'));

  it('waits longer each time and succeeds once the overload passes', async () => {
    await expect(run(google, busy(2))).resolves.toBe('done');
    expect(asked).toEqual(['main', 'main', 'main']);
    expect(caller.waits).toHaveLength(2);
    expect(caller.waits[0]).toBeGreaterThanOrEqual(5_000);
    expect(caller.waits[1]).toBeGreaterThanOrEqual(15_000);
  });

  it('tries the fallback model after the main one, then gives up', async () => {
    const ai = { ...google, fallbackModel: 'spare' };
    await expect(run(ai, busy(4))).resolves.toBe('done');
    expect(asked).toEqual(['main', 'main', 'main', 'main', 'spare']);

    asked = [];
    await expect(run(ai, busy(99))).rejects.toBeInstanceOf(AiBusyError);
    expect(asked).toEqual(['main', 'main', 'main', 'main', 'spare', 'spare']);
  });

  it('makes no more than four tries without a fallback', async () => {
    await expect(run(google, busy(99))).rejects.toBeInstanceOf(AiBusyError);
    expect(asked).toHaveLength(4);
  });

  it('uses the fallback as a deployment on Azure', async () => {
    const azure: AiSettings = {
      ...google,
      provider: 'azure-openai',
      fallbackModel: 'spare',
      azure: { endpoint: 'https://a.openai.azure.com', deployment: 'main', apiVersion: 'x' },
    };
    await run(azure, busy(4));
    expect(asked.at(-1)).toBe('spare');
  });

  it('goes straight to the fallback after a timeout, and repeats the model when there is none', async () => {
    const slow = () => new AiBusyError('timeout', { timedOut: true });
    await run({ ...google, fallbackModel: 'spare' }, [slow()]);
    expect(asked).toEqual(['main', 'spare']);
    asked = [];
    await run(google, [slow()]);
    expect(asked).toEqual(['main', 'main']);
  });

  it('keeps the whole call inside its limit when every request times out', async () => {
    const slow = Array.from({ length: 99 }, () => new AiBusyError('timeout', { timedOut: true }));
    await expect(run(google, slow, LIMITS, Infinity)).rejects.toBeInstanceOf(AiBusyError);
    expect(caller.time).toBeLessThanOrEqual(LIMITS.totalMs);
  });

  it('waits as long as the provider asks, within reason', async () => {
    await run(google, [new AiBusyError('429', { retryAfterMs: 40_000 })]);
    expect(caller.waits[0]).toBeGreaterThanOrEqual(40_000);
    asked = [];
    await expect(
      run(google, [new AiBusyError('429', { retryAfterMs: 3_600_000 })]),
    ).rejects.toBeInstanceOf(AiBusyError);
    expect(asked).toHaveLength(1);
  });

  it('does not repeat a failure that will not pass', async () => {
    await expect(run({ ...google, fallbackModel: 'spare' }, [new Error('no')])).rejects.toThrow(
      'no',
    );
    expect(asked).toEqual(['main']);
  });
});
