import { ConfigService } from '@nestjs/config';
import { generateKeyPairSync } from 'node:crypto';
import { JwtKeysService } from './jwt-keys.service';

function pair(curve = 'prime256v1') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: curve });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function build(auth: Record<string, unknown>): JwtKeysService {
  const config = { getOrThrow: () => auth } as unknown as ConfigService;
  const service = new JwtKeysService(config);
  service.onModuleInit();
  return service;
}

describe('JwtKeysService (rotation)', () => {
  const current = pair();
  const previous = pair();

  it('publishes and trusts the current and the previous key by kid', () => {
    const keys = build({
      ...current,
      keyId: 'k2',
      previousPublicKey: previous.publicKey,
      previousKeyId: 'k1',
    });
    expect(keys.getJwks().keys.map((k) => k.kid)).toEqual(['k2', 'k1']);
    expect(keys.verificationKeyFor('k1')).toBe(previous.publicKey);
    expect(keys.verificationKeyFor(undefined)).toBe(current.publicKey);
    expect(keys.verificationKeyFor('unknown')).toBeNull();
  });

  it('refuses a mismatched pair, a non-P-256 previous key and a reused kid', () => {
    expect(() => build({ ...current, publicKey: previous.publicKey, keyId: 'k2' })).toThrow(
      /does not match/,
    );
    expect(() =>
      build({
        ...current,
        keyId: 'k2',
        previousPublicKey: pair('secp384r1').publicKey,
        previousKeyId: 'k1',
      }),
    ).toThrow(/P-256/);
    expect(() =>
      build({
        ...current,
        keyId: 'k2',
        previousPublicKey: previous.publicKey,
        previousKeyId: 'k2',
      }),
    ).toThrow(/must differ/);
  });
});
