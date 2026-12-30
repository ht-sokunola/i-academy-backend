import { hash as bcryptHash } from 'bcryptjs';
import { PasswordHasher } from './password-hasher.service';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('hashes with argon2id and verifies', async () => {
    const hash = await hasher.hash('CorrectHorse42!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await hasher.verify(hash, 'CorrectHorse42!')).toBe(true);
    expect(await hasher.verify(hash, 'wrong')).toBe(false);
    expect(hasher.needsRehash(hash)).toBe(false);
  });

  it('verifies bcrypt hashes from the old API and flags them for rehashing', async () => {
    const hash = await bcryptHash('CorrectHorse42!', 4);
    expect(await hasher.verify(hash, 'CorrectHorse42!')).toBe(true);
    expect(await hasher.verify(hash, 'wrong')).toBe(false);
    expect(hasher.needsRehash(hash)).toBe(true);
  });

  it('never verifies a missing or unusable hash', async () => {
    expect(await hasher.verify(null, 'anything')).toBe(false);
    expect(await hasher.verify(undefined, 'anything')).toBe(false);
    expect(await hasher.verify('!locked-pending-reset', 'anything')).toBe(false);
    expect(await hasher.verify('!no-password', '!no-password')).toBe(false);
  });
});
