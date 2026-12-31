import { createPublicKey, type JsonWebKey } from 'node:crypto';

const KEY_CACHE_MS = 60 * 60_000;

/** Fetches an identity provider's published signing keys and keeps them for an hour. */
export class JwksKeys {
  private keys = new Map<string, string>();
  private fetchedAt = 0;

  constructor(
    private readonly url: string,
    private readonly label: string,
  ) {}

  /** The PEM public key that signed `rawJwt`, read from the token's key id. */
  async keyFor(rawJwt: string): Promise<string> {
    const kid = readKid(rawJwt);
    if (!kid) throw new Error('Token has no key id');
    if (!this.keys.has(kid) || Date.now() - this.fetchedAt > KEY_CACHE_MS) {
      const res = await fetch(this.url, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`${this.label} keys HTTP ${res.status}`);
      const body = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
      this.keys = new Map(
        body.keys.map((jwk) => [
          jwk.kid,
          createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'pem', type: 'spki' }),
        ]),
      ) as Map<string, string>;
      this.fetchedAt = Date.now();
    }
    const key = this.keys.get(kid);
    if (!key) throw new Error(`Unknown ${this.label} key id`);
    return key;
  }
}

function readKid(rawJwt: string): string | undefined {
  try {
    const header = JSON.parse(Buffer.from(rawJwt.split('.')[0], 'base64url').toString('utf8')) as {
      kid?: unknown;
    };
    return typeof header.kid === 'string' ? header.kid : undefined;
  } catch {
    return undefined;
  }
}
