import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256(secret: string, value: string): Buffer {
  return createHmac('sha256', secret).update(value).digest();
}

export function hmacHex(secret: string, value: string): string {
  return hmacSha256(secret, value).toString('hex');
}

/** 256-bit URL-safe random token (refresh tokens, invite and reset links). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function decodeKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) throw new Error('Encryption key must be 32 bytes (base64).');
  return key;
}

/**
 * AES-256-GCM authenticated encryption for small secrets at rest (outbox payloads). Seals with the
 * current key; opens with the current key or any retired key, so a key can be rotated without
 * losing in-flight rows (GCM's tag check tells the keys apart).
 */
export class SecretBox {
  private readonly key: Buffer;
  private readonly openKeys: Buffer[];

  constructor(base64Key: string, previousBase64Keys: readonly string[] = []) {
    this.key = decodeKey(base64Key);
    this.openKeys = [this.key, ...previousBase64Keys.map(decodeKey)];
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      body.toString('base64url'),
    ].join('.');
  }

  open(sealed: string): string {
    const [version, iv, tag, body] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || body === undefined)
      throw new Error('Malformed sealed value');
    for (const key of this.openKeys) {
      try {
        // Pin the tag length: otherwise GCM would accept truncated (forgeable) tags.
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
          authTagLength: 16,
        });
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([
          decipher.update(Buffer.from(body, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        // Wrong key (or tampered data): try the next one.
      }
    }
    throw new Error('Sealed value could not be authenticated with any configured key');
  }

  /** Binary form for files (e.g. an export kept in Redis): `0x01 ‖ iv(12) ‖ tag(16) ‖ body`. */
  sealBytes(plaintext: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
  }

  openBytes(sealed: Buffer): Buffer {
    if (sealed.length < 29 || sealed[0] !== 1) throw new Error('Malformed sealed value');
    const iv = sealed.subarray(1, 13);
    const tag = sealed.subarray(13, 29);
    const body = sealed.subarray(29);
    for (const key of this.openKeys) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        // Wrong key (or tampered data): try the next one.
      }
    }
    throw new Error('Sealed value could not be authenticated with any configured key');
  }
}
