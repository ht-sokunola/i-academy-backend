import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../../generated/prisma/enums';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { DomainError } from '../errors/domain.error';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * Role check after authentication. Deny by default: a route without `@Roles`, `@Authenticated`
 * or `@Public` is SUPER_ADMIN-only, so a forgotten decorator never opens a route.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets) ?? [
      Role.SUPER_ADMIN,
    ];
    const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user;
    if (!user) throw DomainError.unauthenticated();
    if (!roles.includes(user.role)) {
      throw DomainError.forbidden('You do not have permission to do this.');
    }
    return true;
  }
}
