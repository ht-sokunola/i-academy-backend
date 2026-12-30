import { SetMetadata } from '@nestjs/common';
import { Role } from '../../generated/prisma/enums';

export const ROLES_KEY = 'roles';
/** Limit a route to these roles. A route with neither `@Roles` nor `@Authenticated` is SUPER_ADMIN-only. */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);

export const ALL_ROLES: Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.TRAINER,
  Role.TUTOR,
  Role.STUDENT,
];
/** Any signed-in user, whatever their role. */
export const Authenticated = (): MethodDecorator & ClassDecorator => Roles(...ALL_ROLES);

export const ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];
export const STAFF_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN, Role.TRAINER, Role.TUTOR];
