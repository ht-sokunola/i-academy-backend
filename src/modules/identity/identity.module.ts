import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { AccountMailer } from './account-mailer.service';
import { breachedPasswordProvider } from './breached-password/breached-password.provider';
import { PasswordHasher } from './password-hasher.service';
import { PasswordPolicyService } from './password-policy.service';
import { PasswordTokenService } from './password-token.service';
import { SessionService } from './session.service';
import { UserAccountRepository } from './user-account.repository';

/** Lower layer shared by `auth` and `users` so neither depends on the other. */
@Module({
  imports: [EmailModule],
  providers: [
    UserAccountRepository,
    PasswordHasher,
    PasswordPolicyService,
    breachedPasswordProvider,
    PasswordTokenService,
    SessionService,
    AccountMailer,
  ],
  exports: [
    UserAccountRepository,
    PasswordHasher,
    PasswordPolicyService,
    PasswordTokenService,
    SessionService,
    AccountMailer,
  ],
})
export class IdentityModule {}
