import { createHash } from 'node:crypto';
import { HibpPasswordChecker } from './hibp.checker';

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

function fakeFetch(body: string, status = 200) {
  return jest.fn(() =>
    Promise.resolve(new Response(body, { status })),
  ) as unknown as jest.MockedFunction<typeof fetch>;
}

describe('HibpPasswordChecker', () => {
  const options = { baseUrl: 'https://hibp.test/', timeoutMs: 1000, threshold: 1 };
  const password = 'Password1234';
  const hash = sha1(password);

  it('sends only the 5-char prefix, with padding requested', async () => {
    const fetchFn = fakeFetch('');
    await new HibpPasswordChecker(options, fetchFn).isBreached(password);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`https://hibp.test/range/${hash.slice(0, 5)}`);
    expect(url as string).not.toContain(hash.slice(5));
    expect((init?.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('reports a breach when the suffix is listed with a positive count', async () => {
    const body = `0000000000000000000000000000000000A:0\r\n${hash.slice(5)}:4213\r\n`;
    await expect(
      new HibpPasswordChecker(options, fakeFetch(body)).isBreached(password),
    ).resolves.toBe(true);
  });

  it('ignores padding rows (count 0) and absent suffixes', async () => {
    const padded = `${hash.slice(5)}:0\r\n`;
    await expect(
      new HibpPasswordChecker(options, fakeFetch(padded)).isBreached(password),
    ).resolves.toBe(false);
    await expect(
      new HibpPasswordChecker(options, fakeFetch('ABC:3\r\n')).isBreached(password),
    ).resolves.toBe(false);
  });

  it('fails open (null) when the API errors or is unreachable', async () => {
    await expect(
      new HibpPasswordChecker(options, fakeFetch('', 503)).isBreached(password),
    ).resolves.toBeNull();
    const down = jest.fn(() =>
      Promise.reject(new Error('ECONNREFUSED')),
    ) as unknown as typeof fetch;
    await expect(new HibpPasswordChecker(options, down).isBreached(password)).resolves.toBeNull();
  });
});
