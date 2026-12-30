import { randomBytes } from 'node:crypto';
import { SecretBox } from './crypto.util';

describe('SecretBox (outbox payload encryption)', () => {
  const box = new SecretBox(randomBytes(32).toString('base64'));

  it('round-trips and uses a fresh IV each time', () => {
    const a = box.seal('{"link":"https://x/reset?token=abc"}');
    const b = box.seal('{"link":"https://x/reset?token=abc"}');
    expect(a).not.toBe(b);
    expect(box.open(a)).toBe('{"link":"https://x/reset?token=abc"}');
  });

  it('rejects tampering and other keys', () => {
    const sealed = box.seal('secret');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => new SecretBox(randomBytes(32).toString('base64')).open(sealed)).toThrow();
  });

  it('opens values sealed with a retired key after rotation, and seals with the new one', () => {
    const oldKey = randomBytes(32).toString('base64');
    const newKey = randomBytes(32).toString('base64');
    const sealedBefore = new SecretBox(oldKey).seal('in-flight');
    const rotated = new SecretBox(newKey, [oldKey]);
    expect(rotated.open(sealedBefore)).toBe('in-flight');
    expect(new SecretBox(newKey).open(rotated.seal('fresh'))).toBe('fresh');
    expect(() => new SecretBox(newKey).open(sealedBefore)).toThrow(/any configured key/);
  });

  it('refuses truncated authentication tags', () => {
    const sealed = box.seal('secret').split('.');
    sealed[2] = Buffer.from(sealed[2], 'base64url').subarray(0, 4).toString('base64url');
    expect(() => box.open(sealed.join('.'))).toThrow();
  });

  it('round-trips bytes, opens them after a key rotation, and refuses tampering', () => {
    const data = randomBytes(5_000);
    const sealed = box.sealBytes(data);
    expect(box.openBytes(sealed).equals(data)).toBe(true);
    expect(box.sealBytes(data).equals(sealed)).toBe(false);

    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    expect(() => box.openBytes(tampered)).toThrow(/any configured key/);
    expect(() => box.openBytes(sealed.subarray(0, 20))).toThrow(/Malformed/);

    const oldKey = randomBytes(32).toString('base64');
    const before = new SecretBox(oldKey).sealBytes(data);
    const rotated = new SecretBox(randomBytes(32).toString('base64'), [oldKey]);
    expect(rotated.openBytes(before).equals(data)).toBe(true);
  });
});
