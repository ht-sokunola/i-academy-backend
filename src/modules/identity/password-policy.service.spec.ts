import { Test } from '@nestjs/testing';
import { DomainError } from '../../common/errors/domain.error';
import { BREACHED_PASSWORD_CHECKER } from './breached-password/breached-password.checker';
import { PasswordPolicyService } from './password-policy.service';

describe('PasswordPolicyService', () => {
  async function build(result: boolean | null) {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PasswordPolicyService,
        {
          provide: BREACHED_PASSWORD_CHECKER,
          useValue: { isBreached: () => Promise.resolve(result) },
        },
      ],
    }).compile();
    return moduleRef.get(PasswordPolicyService);
  }

  it('rejects a breached password with a field error', async () => {
    const policy = await build(true);
    await expect(policy.assertAcceptable('Password1234')).rejects.toMatchObject({
      code: 'PASSWORD_BREACHED',
      field: 'password',
    });
    await expect(policy.assertAcceptable('Password1234')).rejects.toBeInstanceOf(DomainError);
  });

  it('accepts clean passwords and fails open when the check is unavailable', async () => {
    await expect((await build(false)).assertAcceptable('x')).resolves.toBeUndefined();
    await expect((await build(null)).assertAcceptable('x')).resolves.toBeUndefined();
  });
});
