import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';
import { randomUUID } from 'node:crypto';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { assertUnused, stillActive } from '../../common/errors/in-use';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { decodeUpload, IMAGE_TYPES } from '../../common/utils/upload.util';
import { RateLimiterService } from '../../core/cache/rate-limiter.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import { Role, UserStatus } from '../../generated/prisma/enums';
import { AccountMailer } from '../identity/account-mailer.service';
import { NO_PASSWORD, PasswordHasher } from '../identity/password-hasher.service';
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
      this.users.list(filter, query.skip, query.limit, query),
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

  /** An admin adds trainers; every other account is the super admin's to add. */
  async createAs(actor: AuthenticatedUser, input: CreateUserDto): Promise<UserDto> {
    if (actor.role !== Role.SUPER_ADMIN) {
      if (input.role !== Role.TRAINER) {
        throw DomainError.forbidden('An admin can only add trainers here.');
      }
      if (input.password) {
        throw DomainError.forbidden('Trainers choose their own password from the emailed link.');
      }
    }
    return this.create(input);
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
    // The users route is the super admin's, but the tutors screen reaches this as an admin: a
    // tutor record outlives a promotion, and must not become a way to edit an admin's account.
    this.assertMayManage(actor, existing);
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

  /** The signed-in person's own phone number; an explicit null clears it. */
  async updateOwnPhone(id: string, phone: string | null): Promise<UserDto> {
    const { profile } = await this.require(id);
    const names = { firstName: profile?.firstName ?? '', lastName: profile?.lastName ?? '' };
    return this.present(await this.save(id, {}, { ...names, phone }, null));
  }

  async updateRole(actor: AuthenticatedUser, id: string, role: Role): Promise<UserDto> {
    const user = await this.require(id);
    if (user.role === role) return this.present(user);
    this.assertNotSelf(actor, id, 'role');
    if (role === Role.SUPER_ADMIN) await this.assertNoSuperAdmin();
    await this.assertRoleUnused(id, role);
    return this.present(await this.save(id, { role }, undefined, 'role_changed'));
  }

  /** A student's record, or the tracks someone teaches, would be left without their owner. */
  private async assertRoleUnused(id: string, role: Role): Promise<void> {
    const { student, teaches } = await this.users.roleUse(id);
    const stillTeaches = role === Role.TUTOR || role === Role.TRAINER;
    if (student || (teaches && !stillTeaches)) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        student
          ? 'This person has a student record, so their role can’t be changed.'
          : 'This person still teaches a track. Take them off it before changing their role.',
        'role',
      );
    }
  }

  async updateStatus(actor: AuthenticatedUser, id: string, status: UserStatus): Promise<UserDto> {
    const user = await this.require(id);
    this.assertNotSelf(actor, id, 'status');
    this.assertMayManage(actor, user);
    if (user.status === status) return this.present(user);
    return this.present(await this.save(id, statusChange(status), undefined, 'status_changed'));
  }

  /** Deletes an account that is not active and has no history (super admin). */
  async remove(actor: AuthenticatedUser, id: string): Promise<void> {
    const user = await this.require(id);
    if (user.status === UserStatus.ACTIVE) {
      throw stillActive('An active account can’t be deleted. Deactivate it first.');
    }
    await this.erase(actor, id);
  }

  /**
   * Deletes an account with its profile, tutor record and files. Refused once anything in the
   * portal is attributed to the person: deactivate those. The caller has checked it is not active.
   */
  async erase(actor: AuthenticatedUser, id: string): Promise<void> {
    const files = await this.eraseRecords(actor, id);
    for (const key of files) await this.storage.delete(key);
  }

  /** Switches an account off and keeps it, for people whose records must stay attributable. */
  async deactivate(actor: AuthenticatedUser, id: string): Promise<UserDto> {
    await this.require(id);
    this.assertNotSelf(actor, id, 'status');
    return this.present(
      await this.save(id, { status: UserStatus.INACTIVE }, undefined, 'deactivated'),
    );
  }

  async uploadAvatar(actor: AuthenticatedUser, id: string, input: UploadAvatarDto) {
    const user = await this.requirePictureOwner(actor, id);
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
    const user = await this.requirePictureOwner(actor, id);
    const key = user.profile?.avatarKey;
    if (!key) throw DomainError.notFound('No avatar to delete');
    await this.users.setAvatarKey(user, null);
    await this.storage.delete(key);
    return this.get(id);
  }

  /** Sends a fresh "set up your account" link; the earlier link stops working. */
  async resendInvitation(actor: AuthenticatedUser, id: string): Promise<void> {
    const user = await this.require(id);
    // A new link retires the account's pending one, a password reset included.
    this.assertMayManage(actor, user);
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
  private async eraseRecords(actor: AuthenticatedUser, id: string): Promise<string[]> {
    await this.users.lock(id);
    const user = await this.require(id);
    if (actor.id === id) throw DomainError.forbidden('You can’t delete your own account.');
    this.assertMayManage(actor, user);
    if (user.role === Role.SUPER_ADMIN) {
      throw DomainError.forbidden('The super admin account can’t be deleted.');
    }
    assertUnused(
      'This account',
      await this.users.footprint(user),
      'Keep it inactive, so those records still show who they belong to.',
    );
    return this.users.erase(id);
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
    // A set-up or reset link was sent to the address, and for the account, as they were: after
    // a new email or password, or once the account is switched off, it must stop working.
    const retiresLinks =
      data.email !== undefined ||
      data.passwordHash !== undefined ||
      (data.status !== undefined && data.status !== UserStatus.ACTIVE);
    if (retiresLinks) await this.tokens.revokeAll(id);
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

  /** Your own picture, or as an admin that of someone you manage. */
  private async requirePictureOwner(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<UserWithProfile> {
    const self = actor.id === id;
    if (!self && actor.role !== Role.SUPER_ADMIN && actor.role !== Role.ADMIN) {
      throw DomainError.forbidden('You can only change your own profile picture.');
    }
    const user = await this.require(id);
    if (!self) this.assertMayManage(actor, user);
    return user;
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
