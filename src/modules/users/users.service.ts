import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';
import { randomUUID } from 'node:crypto';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { decodeUpload, IMAGE_TYPES } from '../../common/utils/upload.util';
import { RateLimiterService } from '../../core/cache/rate-limiter.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import { Role, UserStatus } from '../../generated/prisma/enums';
import { AccountMailer } from '../identity/account-mailer.service';
import { PasswordHasher } from '../identity/password-hasher.service';
import { PasswordPolicyService } from '../identity/password-policy.service';
import { PasswordTokenService } from '../identity/password-token.service';
import { SessionService } from '../identity/session.service';
import type {
  CreateUserDto,
  ListUsersQueryDto,
  UpdateUserDto,
  UploadAvatarDto,
} from './dto/users.dto';
import type { UserCountsDto, UserDto } from './dto/users.responses';
import { UsersRepository, UserWithProfile } from './users.repository';

/** Stored when an account has no password yet; it can never verify. */
const NO_PASSWORD = '!no-password';
/** Roles that teach, and so need a tutor profile. */
const TEACHING_ROLES = new Set<Role>([Role.TUTOR, Role.TRAINER]);

const userNotFound = () => DomainError.notFound('User not found');

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly hasher: PasswordHasher,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly tokens: PasswordTokenService,
    private readonly sessions: SessionService,
    private readonly mailer: AccountMailer,
    private readonly storage: ObjectStorage,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  async list(query: ListUsersQueryDto) {
    const filter = { role: query.role, status: query.status, search: query.search };
    const [{ users, total }, byStatus] = await Promise.all([
      this.users.list(filter, query.skip, query.limit),
      this.users.countByStatus(filter),
    ]);
    const counts: UserCountsDto = {
      active: byStatus[UserStatus.ACTIVE] ?? 0,
      inactive: byStatus[UserStatus.INACTIVE] ?? 0,
      pending: byStatus[UserStatus.PENDING] ?? 0,
    };
    return {
      users: await Promise.all(users.map((u) => this.present(u))),
      pagination: pagination(query, total),
      counts,
    };
  }

  async get(id: string): Promise<UserDto> {
    return this.present(await this.require(id));
  }

  async create(input: CreateUserDto): Promise<UserDto> {
    if (await this.users.emailTaken(input.email)) throw emailTaken();
    if (input.role === Role.SUPER_ADMIN) await this.assertNoSuperAdmin();
    // Outbound breach check and the slow hash stay outside the transaction.
    let passwordHash = NO_PASSWORD;
    if (input.password) {
      await this.passwordPolicy.assertAcceptable(input.password);
      passwordHash = await this.hasher.hash(input.password);
    }
    const { user, emailId } = await this.insert(input, passwordHash);
    if (emailId) await this.mailer.dispatch([emailId]);
    return this.present(user);
  }

  async update(actor: AuthenticatedUser, id: string, input: UpdateUserDto): Promise<UserDto> {
    const existing = await this.require(id);
    const data: Parameters<UsersRepository['update']>[1] = {};

    if (input.email && input.email.toLowerCase() !== existing.email.toLowerCase()) {
      if (await this.users.emailTaken(input.email, id)) throw emailTaken();
      data.email = input.email;
    }
    if (input.role && input.role !== existing.role) {
      this.assertNotSelf(actor, id, 'role');
      if (input.role === Role.SUPER_ADMIN) await this.assertNoSuperAdmin();
      data.role = input.role;
    }
    if (input.status && input.status !== existing.status) {
      this.assertNotSelf(actor, id, 'status');
      Object.assign(data, statusChange(input.status));
    }
    if (input.password) {
      await this.passwordPolicy.assertAcceptable(input.password);
      data.passwordHash = await this.hasher.hash(input.password);
    }
    const profile =
      input.firstName !== undefined || input.lastName !== undefined || input.phone !== undefined
        ? {
            firstName: input.firstName ?? existing.profile?.firstName ?? '',
            lastName: input.lastName ?? existing.profile?.lastName ?? '',
            // An explicit null clears the phone number.
            phone: input.phone === undefined ? (existing.profile?.phone ?? null) : input.phone,
          }
        : undefined;

    // A new role, status, email or password makes the current sessions stale.
    const endSessions = Object.keys(data).length > 0;
    return this.present(await this.save(id, data, profile, endSessions ? 'account_changed' : null));
  }

  async updateRole(actor: AuthenticatedUser, id: string, role: Role): Promise<UserDto> {
    const user = await this.require(id);
    if (user.role === role) return this.present(user);
    this.assertNotSelf(actor, id, 'role');
    if (role === Role.SUPER_ADMIN) await this.assertNoSuperAdmin();
    return this.present(await this.save(id, { role }, undefined, 'role_changed'));
  }

  async updateStatus(actor: AuthenticatedUser, id: string, status: UserStatus): Promise<UserDto> {
    const user = await this.require(id);
    this.assertNotSelf(actor, id, 'status');
    this.assertMayManage(actor, user);
    if (user.status === status) return this.present(user);
    return this.present(await this.save(id, statusChange(status), undefined, 'status_changed'));
  }

  /** Accounts are never removed (their records must stay attributable): this deactivates. */
  async deactivate(actor: AuthenticatedUser, id: string): Promise<UserDto> {
    await this.require(id);
    this.assertNotSelf(actor, id, 'status');
    return this.present(
      await this.save(id, { status: UserStatus.INACTIVE }, undefined, 'deactivated'),
    );
  }

  async uploadAvatar(actor: AuthenticatedUser, id: string, input: UploadAvatarDto) {
    this.assertSelfOrAdmin(actor, id);
    const user = await this.require(id);
    const file = decodeUpload(
      input,
      IMAGE_TYPES,
      'Choose a PNG, JPG, GIF or WebP image for the profile picture.',
    );
    const previous = user.profile?.avatarKey ?? null;
    const key = `users/${id}/avatar/${randomUUID()}.${file.extension}`;
    await this.storage.put(key, file.buffer, file.contentType);
    try {
      await this.users.setAvatarKey(user, key);
    } catch (err) {
      await this.storage.delete(key);
      throw err;
    }
    if (previous) await this.storage.delete(previous);
    return this.get(id);
  }

  async deleteAvatar(actor: AuthenticatedUser, id: string): Promise<UserDto> {
    this.assertSelfOrAdmin(actor, id);
    const user = await this.require(id);
    const key = user.profile?.avatarKey;
    if (!key) throw DomainError.notFound('No avatar to delete');
    await this.users.setAvatarKey(user, null);
    await this.storage.delete(key);
    return this.get(id);
  }

  /** Sends a fresh "set up your account" link; the earlier link stops working. */
  async resendInvitation(id: string): Promise<void> {
    const user = await this.require(id);
    const limit = await this.rateLimiter.hit(`invite:${id}`, 5, 3600);
    if (!limit.allowed) {
      throw DomainError.tooMany(
        ErrorCode.RATE_LIMITED,
        'This invitation has been sent several times in the last hour. Try again later.',
        limit.retryAfterSeconds,
      );
    }
    const emailId = await this.invite(user);
    await this.mailer.dispatch([emailId]);
  }

  // ─── transactions ───

  @Transactional()
  private async insert(
    input: CreateUserDto,
    passwordHash: string,
  ): Promise<{ user: UserWithProfile; emailId: string | null }> {
    const user = await this.users.create(
      {
        email: input.email,
        passwordHash,
        role: input.role,
        status: input.status ?? UserStatus.ACTIVE,
      },
      input.firstName || input.lastName || input.phone
        ? {
            firstName: input.firstName ?? '',
            lastName: input.lastName ?? '',
            phone: input.phone ?? null,
          }
        : undefined,
    );
    if (TEACHING_ROLES.has(input.role)) await this.users.ensureTutorProfile(user.id);
    // Students get their account through an application, not an invitation.
    const emailId = input.role === Role.STUDENT ? null : await this.invite(user);
    return { user, emailId };
  }

  @Transactional()
  private async invite(user: UserWithProfile): Promise<string> {
    const token = await this.tokens.issue(user.id, this.mailer.setupTtlMs);
    return this.mailer.queueInvitation(
      { id: user.id, email: user.email, firstName: user.profile?.firstName },
      token,
    );
  }

  @Transactional()
  private async save(
    id: string,
    data: Parameters<UsersRepository['update']>[1],
    profile: Parameters<UsersRepository['update']>[2],
    endSessionsReason: string | null,
  ): Promise<UserWithProfile> {
    const user = await this.users.update(id, data, profile);
    if (TEACHING_ROLES.has(user.role)) await this.users.ensureTutorProfile(id);
    if (endSessionsReason) await this.sessions.revokeAllForUser(id, endSessionsReason);
    return user;
  }

  // ─── rules ───

  private async require(id: string): Promise<UserWithProfile> {
    const user = await this.users.findById(id);
    if (!user) throw userNotFound();
    return user;
  }

  private async assertNoSuperAdmin(): Promise<void> {
    if ((await this.users.countByRole(Role.SUPER_ADMIN)) > 0) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'A super admin already exists on this platform',
        'role',
      );
    }
  }

  /** Nobody changes their own role or status: one slip would lock the platform's owner out. */
  private assertNotSelf(actor: AuthenticatedUser, id: string, what: 'role' | 'status'): void {
    if (actor.id === id) throw DomainError.forbidden(`You can't change your own ${what}.`);
  }

  /** An admin manages students, tutors and trainers; only the super admin manages admins. */
  private assertMayManage(actor: AuthenticatedUser, target: UserWithProfile): void {
    if (actor.role === Role.SUPER_ADMIN) return;
    if (target.role === Role.SUPER_ADMIN || target.role === Role.ADMIN) {
      throw DomainError.forbidden('Only the super admin can change an admin account.');
    }
  }

  private assertSelfOrAdmin(actor: AuthenticatedUser, id: string): void {
    if (actor.id === id || actor.role === Role.SUPER_ADMIN || actor.role === Role.ADMIN) return;
    throw DomainError.forbidden('You can only change your own profile picture.');
  }

  private async present(user: UserWithProfile): Promise<UserDto> {
    const avatarKey = user.profile?.avatarKey;
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      status: user.status,
      firstName: user.profile?.firstName ?? undefined,
      lastName: user.profile?.lastName ?? undefined,
      avatarUrl: avatarKey
        ? await this.storage.signedUrl(avatarKey, DOCUMENT_URL_TTL_SECONDS)
        : null,
      profile: user.profile ? { phone: user.profile.phone ?? undefined } : undefined,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
      lastLogin: user.lastLogin?.toISOString() ?? null,
    };
  }
}

const emailTaken = () => DomainError.conflict(ErrorCode.CONFLICT, 'Email already exists', 'email');

/** Re-activating an account also clears a lockout. */
function statusChange(status: UserStatus) {
  return status === UserStatus.ACTIVE
    ? { status, failedLoginAttempts: 0, lockedAt: null }
    : { status };
}
