import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { generateKeyPairSync } from 'node:crypto';
import { MicrosoftJwksIdTokenVerifier } from './microsoft-id-token.verifier';

const TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT = '99999999-2222-4333-8444-555555555555';
const CLIENT = 'portal-client-id';
const KID = 'key-1';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwt = new JwtService();

function verifier(auth: { microsoftClientId: string; microsoftTenantId: string }) {
  const config = { getOrThrow: () => auth } as unknown as ConfigService;
  return new MicrosoftJwksIdTokenVerifier(jwt, config);
}

function token(
  claims: Record<string, unknown>,
  options: { tenant?: string; audience?: string; key?: typeof privateKey } = {},
): string {
  const tenant = options.tenant ?? TENANT;
  return jwt.sign(
    { tid: tenant, ...claims },
    {
      privateKey: (options.key ?? privateKey).export({ format: 'pem', type: 'pkcs8' }),
      algorithm: 'RS256',
      keyid: KID,
      issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
      audience: options.audience ?? CLIENT,
      expiresIn: 300,
    },
  );
}

describe('MicrosoftJwksIdTokenVerifier', () => {
  let fetched: string[];

  beforeEach(() => {
    fetched = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      fetched.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID };
      return Promise.resolve(new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }));
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const configured = () => verifier({ microsoftClientId: CLIENT, microsoftTenantId: TENANT });

  it('returns the mail address, then the sign-in name, from a token of the configured tenant', async () => {
    const emails = await configured().verify(
      token({ email: 'Ada@Example.com', preferred_username: 'ada.obi@example.com' }),
    );
    expect(emails).toEqual(['ada@example.com', 'ada.obi@example.com']);
    expect(fetched).toEqual([`https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys`]);
  });

  it('uses the sign-in name when the token has no mail address', async () => {
    const emails = await configured().verify(token({ preferred_username: 'ada@example.com' }));
    expect(emails).toEqual(['ada@example.com']);
  });

  it('refuses a token from another tenant, even one signed with a trusted key', async () => {
    const fromElsewhere = token({ email: 'ada@example.com' }, { tenant: OTHER_TENANT });
    await expect(configured().verify(fromElsewhere)).rejects.toMatchObject({ status: 401 });

    // Right issuer, but the tenant claim names another directory.
    const mixed = token({ email: 'ada@example.com', tid: OTHER_TENANT });
    await expect(configured().verify(mixed)).rejects.toMatchObject({ status: 401 });
  });

  it('refuses a token issued for another app or signed with an unknown key', async () => {
    const otherApp = token({ email: 'ada@example.com' }, { audience: 'another-app' });
    await expect(configured().verify(otherApp)).rejects.toMatchObject({ status: 401 });

    const forged = token({ email: 'ada@example.com' }, { key: stranger.privateKey });
    await expect(configured().verify(forged)).rejects.toMatchObject({ status: 401 });

    await expect(configured().verify('not-a-token')).rejects.toMatchObject({ status: 401 });
  });

  it('refuses a token that names no email address', async () => {
    await expect(
      configured().verify(token({ preferred_username: 'ada-without-domain' })),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('answers "not set up" without calling Microsoft when it is not configured', async () => {
    const unset = verifier({ microsoftClientId: '', microsoftTenantId: '' });
    await expect(unset.verify(token({ email: 'ada@example.com' }))).rejects.toMatchObject({
      status: 503,
    });
    expect(fetched).toEqual([]);
  });
});
