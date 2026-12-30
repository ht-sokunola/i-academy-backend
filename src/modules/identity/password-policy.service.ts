import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  BREACHED_PASSWORD_CHECKER,
  type BreachedPasswordChecker,
} from './breached-password/breached-password.checker';

const BREACHED_MESSAGE =
  'This password has appeared in a data breach, so it is easy to guess. Choose a different one.';

/**
 * Server-side checks beyond the DTO rule: rejects passwords found in known breaches.
 * Runs before any transaction, because no network call belongs inside one.
 */
@Injectable()
export class PasswordPolicyService {
  constructor(
    @Inject(BREACHED_PASSWORD_CHECKER) private readonly breached: BreachedPasswordChecker,
  ) {}

  async assertAcceptable(password: string): Promise<void> {
    if ((await this.breached.isBreached(password)) === true) {
      throw new DomainError(
        ErrorCode.PASSWORD_BREACHED,
        BREACHED_MESSAGE,
        HttpStatus.BAD_REQUEST,
        'password',
        [{ field: 'password', message: BREACHED_MESSAGE }],
      );
    }
  }
}
