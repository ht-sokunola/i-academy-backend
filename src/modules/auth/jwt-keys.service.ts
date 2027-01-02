import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPrivateKey, createPublicKey, KeyObject } from 'node:crypto';
import type { AuthConfig } from '../../config';
import type { JwkDto, JwksDto } from './dto/jwks.dto';

/** Every key here is an EC P-256 one (see `assertEs256`), so these are always present. */
type EcPublicKey = Pick<JwkDto, 'kty' | 'crv' | 'x' | 'y'>;

/**
 * ES256 signing keys. The public half is served as JWKS so the Next.js middleware can
 * verify access tokens locally without a shared secret. Rotation: tokens are signed with the
 * current key only, while a retired public key (`JWT_PREVIOUS_*`) stays trusted — and published —
 * until the tokens it signed have expired.
 */
@Injectable()
export class JwtKeysService implements OnModuleInit {
  private readonly auth: AuthConfig;
  private readonly verificationKeys = new Map<string, string>();
  private jwks!: JwksDto;

  constructor(config: ConfigService) {
    this.auth = config.getOrThrow<AuthConfig>('auth');
  }

  onModuleInit(): void {
    const privateKey = createPrivateKey(this.auth.privateKey);
    const publicKey = createPublicKey(this.auth.publicKey);
    assertEs256(privateKey, 'JWT_PRIVATE_KEY');
    const derived = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' });
    if (derived !== publicKey.export({ format: 'pem', type: 'spki' })) {
      throw new Error('JWT_PUBLIC_KEY does not match JWT_PRIVATE_KEY.');
    }
    const keys: [string, KeyObject][] = [[this.auth.keyId, publicKey]];
    if (this.auth.previousPublicKey && this.auth.previousKeyId === this.auth.keyId) {
      throw new Error('JWT_PREVIOUS_KEY_ID must differ from JWT_KEY_ID.');
    }
    if (this.auth.previousPublicKey && this.auth.previousKeyId) {
      const previous = createPublicKey(this.auth.previousPublicKey);
      assertEs256(previous, 'JWT_PREVIOUS_PUBLIC_KEY');
      keys.push([this.auth.previousKeyId, previous]);
    }
    this.jwks = { keys: [] };
    for (const [kid, key] of keys) {
      this.verificationKeys.set(kid, key.export({ format: 'pem', type: 'spki' }) as string);
      this.jwks.keys.push({
        ...(key.export({ format: 'jwk' }) as EcPublicKey),
        kid,
        alg: 'ES256',
        use: 'sig',
      });
    }
  }

  /** PEM for a token's `kid`; tokens without one are checked against the current key. */
  verificationKeyFor(kid: string | undefined): string | null {
    return this.verificationKeys.get(kid ?? this.auth.keyId) ?? null;
  }

  getJwks(): JwksDto {
    return this.jwks;
  }
}

function assertEs256(key: KeyObject, name: string): void {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(`${name} must be an EC P-256 key (ES256).`);
  }
}
