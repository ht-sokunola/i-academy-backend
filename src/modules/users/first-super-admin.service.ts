import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional } from '@nestjs-cls/transactional';
import { isEmail } from 'class-validator';
import { parseArgs } from 'node:util';
import type { EmailConfig } from '../../config';
import { EmailOutboxStatus, Role, UserStatus } from '../../generated/prisma/enums';
import { EmailOutboxRepository } from '../email/email-outbox.repository';
import { AccountMailer } from '../identity/account-mailer.service';
import { NO_PASSWORD } from '../identity/password-hasher.service';
import { PasswordTokenService } from '../identity/password-token.service';
import { SessionService } from '../identity/session.service';
import { UsersRepository, UserWithProfile } from './users.repository';

export const FIRST_SUPER_ADMIN_USAGE = `Usage: node dist/first-super-admin.js --email=<address>

Gives a new installation its first super admin: emails that address a link to choose a password.
Nobody can sign in with the account until the link has been used. Refuses when an active super
admin already exists. Safe to run again if the email does not arrive: the earlier link stops working.`;

/** A reason not to go ahead, worded for the person at the terminal. Nothing was changed. */
export class FirstSuperAdminRefusedError extends Error {}

export interface PreparedSuperAdmin {
  /** `created`: a new account. `claimed`: one nobody has used yet. `unlocked`: a locked one. */
  outcome: 'created' | 'claimed' | 'unlocked';
  email: string;
  emailId: string;
}

/** Reads the address from the command line. Passwords are never taken there: shells keep history. */
export function readEmailArgument(args: string[]): string {
  let email: string | undefined;
  try {
    email = parseArgs({ args, options: { email: { type: 'string' } } }).values.email;
  } catch {
    // The argument itself is not repeated: it may be a password typed by mistake.
    throw new FirstSuperAdminRefusedError(
      `--email is the only option.\n\n${FIRST_SUPER_ADMIN_USAGE}`,
    );
  }
  const address = email?.trim().toLowerCase() ?? '';
  if (!isEmail(address) || address.length > 254) {
    throw new FirstSuperAdminRefusedError(
      `Give the super admin's email address.\n\n${FIRST_SUPER_ADMIN_USAGE}`,
    );
  }
  return address;
}

/** No one has ever been able to sign in with it: the account the migrations leave, or ours. */
const neverUsed = (user: UserWithProfile): boolean =>
  user.lastLogin === null && user.passwordHash.startsWith('!');

/**
 * Behind `dist/first-super-admin.js` only: no route and no start-up hook reaches it. The account
 * stays LOCKED until the emailed link is used (a password reset unlocks it), so a mistyped
 * address or a lost email leaves nothing usable and the command can be run again.
 */
@Injectable()
export class FirstSuperAdminService {
  constructor(
    private readonly users: UsersRepository,
    private readonly tokens: PasswordTokenService,
    private readonly sessions: SessionService,
    private readonly mailer: AccountMailer,
    private readonly outbox: EmailOutboxRepository,
    private readonly config: ConfigService,
  ) {}

  async prepare(email: string): Promise<PreparedSuperAdmin> {
    const prepared = await this.write(email);
    await this.mailer.dispatch([prepared.emailId]);
    return prepared;
  }

  /** Follows the email for a while and says what became of it. */
  async delivery(
    emailId: string,
    { attempts = 30, everyMs = 1_000 } = {},
  ): Promise<{ sent: boolean; message: string }> {
    let row = await this.outbox.findById(emailId);
    for (let i = 1; i < attempts && row && !settled(row.status); i++) {
      await new Promise((resolve) => setTimeout(resolve, everyMs));
      row = await this.outbox.findById(emailId);
    }
    if (row?.status === EmailOutboxStatus.SENT) {
      const { transport } = this.config.getOrThrow<EmailConfig>('email');
      return transport === 'smtp'
        ? { sent: true, message: 'The mail server accepted the email.' }
        : {
            sent: false,
            message: `EMAIL_TRANSPORT is "${transport}", so no email left this server. Set it to smtp and run this again.`,
          };
    }
    if (row?.status === EmailOutboxStatus.FAILED) {
      return {
        sent: false,
        message: `The mail server refused the email (${row.lastError}). Check SMTP_URL, EMAIL_FROM and the address, restart the worker and run this again.`,
      };
    }
    if (row?.attempts) {
      return {
        sent: false,
        message: `The email has not gone out yet (${row.lastError ?? 'still sending'}). The worker keeps trying for about 20 minutes. If SMTP_URL is wrong, correct it, restart the worker and run this again.`,
      };
    }
    return {
      sent: false,
      message:
        'The email is waiting: no worker has picked it up. Start the worker (node dist/worker.js) with the same DATABASE_URL, REDIS_URL and APP_ENCRYPTION_KEY, and it will be sent.',
    };
  }

  @Transactional()
  private async write(email: string): Promise<PreparedSuperAdmin> {
    await this.users.lockSuperAdmins();
    const existing = await this.users.listByRole(Role.SUPER_ADMIN);
    if (existing.some((user) => user.status === UserStatus.ACTIVE)) {
      throw new FirstSuperAdminRefusedError(
        'An active super admin already exists, so nothing was changed. They can use "Forgot password" on the sign-in page.',
      );
    }

    const account =
      existing.find((user) => user.email.toLowerCase() === email) ?? existing.find(neverUsed);
    if (!account && existing.length) {
      throw new FirstSuperAdminRefusedError(
        'A super admin account that has been used already exists under another address, so nothing was changed. Run this with that address.',
      );
    }
    if (await this.users.emailTaken(email, account?.id)) {
      throw new FirstSuperAdminRefusedError(
        'That address belongs to an account with another role. Use a different address.',
      );
    }

    if (!account) {
      const user = await this.users.create(
        {
          email,
          passwordHash: NO_PASSWORD,
          role: Role.SUPER_ADMIN,
          status: UserStatus.LOCKED,
        },
        { firstName: 'Super', lastName: 'Admin', phone: null },
      );
      return { outcome: 'created', email, emailId: await this.invite(user) };
    }

    if (neverUsed(account)) {
      const user = await this.users.update(account.id, { email, status: UserStatus.LOCKED });
      return { outcome: 'claimed', email, emailId: await this.invite(user) };
    }

    if (account.status !== UserStatus.LOCKED) {
      throw new FirstSuperAdminRefusedError(
        `That super admin account was switched off (${account.status}), not locked, so nothing was changed.`,
      );
    }
    await this.sessions.revokeAllForUser(account.id, 'locked');
    const token = await this.tokens.issue(account.id, this.mailer.resetTtlMs);
    const emailId = await this.mailer.queuePasswordReset(recipient(account), token);
    return { outcome: 'unlocked', email, emailId };
  }

  private async invite(user: UserWithProfile): Promise<string> {
    const token = await this.tokens.issue(user.id, this.mailer.setupTtlMs);
    return this.mailer.queueInvitation(recipient(user), token);
  }
}

const recipient = (user: UserWithProfile) => ({
  id: user.id,
  email: user.email,
  firstName: user.profile?.firstName,
});

const settled = (status: EmailOutboxStatus): boolean =>
  status === EmailOutboxStatus.SENT || status === EmailOutboxStatus.FAILED;
