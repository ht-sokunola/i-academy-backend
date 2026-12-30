import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';
import { DomainError } from '../../common/errors/domain.error';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { Role } from '../../generated/prisma/enums';
import {
  DEFAULT_ROLE_PERMISSIONS,
  Permission,
  PERMISSION_CATEGORIES,
  PERMISSIONS,
} from './permission-catalogue';

export type RolePermissionMap = Partial<Record<Role, string[]>>;

const ROLES = new Set<string>(Object.values(Role));
const KNOWN = new Set<string>(PERMISSIONS);

@Injectable()
export class RolePermissionsService extends PrismaRepository {
  /** Saved permissions per role, or the defaults while nothing has been saved yet. */
  async getAll(): Promise<RolePermissionMap> {
    const rows = await this.db.rolePermission.findMany({
      orderBy: [{ role: 'asc' }, { permission: 'asc' }],
    });
    if (rows.length === 0) {
      return Object.fromEntries(
        Object.values(Role).map((role) => [role, [...DEFAULT_ROLE_PERMISSIONS[role]]]),
      );
    }
    const result: RolePermissionMap = {};
    for (const row of rows) (result[row.role] ??= []).push(row.permission);
    return result;
  }

  categories() {
    return PERMISSION_CATEGORIES;
  }

  /** Replaces the permissions of each role named in `mappings`; other roles are left alone. */
  async replace(mappings: unknown): Promise<RolePermissionMap> {
    const clean = validate(mappings);
    await this.write(clean);
    return this.getAll();
  }

  @Transactional()
  private async write(mappings: [Role, Permission[]][]): Promise<void> {
    await this.db.rolePermission.deleteMany({ where: { role: { in: mappings.map(([r]) => r) } } });
    await this.db.rolePermission.createMany({
      data: mappings.flatMap(([role, permissions]) =>
        permissions.map((permission) => ({ role, permission })),
      ),
    });
  }
}

function validate(mappings: unknown): [Role, Permission[]][] {
  if (typeof mappings !== 'object' || mappings === null || Array.isArray(mappings)) {
    throw DomainError.validation('mappings', 'mappings object is required');
  }
  const entries = Object.entries(mappings);
  if (entries.length === 0) {
    throw DomainError.validation('mappings', 'Choose at least one role to update.');
  }
  return entries.map(([role, permissions]) => {
    if (!ROLES.has(role)) {
      throw DomainError.validation('mappings', `Unknown role "${role}"`);
    }
    if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== 'string')) {
      throw DomainError.validation('mappings', `Permissions for "${role}" must be a list`);
    }
    const unknown = (permissions as string[]).find((p) => !KNOWN.has(p));
    if (unknown !== undefined) {
      throw DomainError.validation(
        'mappings',
        `Invalid permission "${unknown}" for role "${role}"`,
      );
    }
    if (role === Role.SUPER_ADMIN && !permissions.includes('full_access')) {
      throw DomainError.validation(
        'mappings',
        'SUPER_ADMIN must always have full_access permission',
      );
    }
    return [role as Role, [...new Set(permissions as Permission[])]];
  });
}
