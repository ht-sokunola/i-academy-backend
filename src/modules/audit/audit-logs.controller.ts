import { Controller, Get, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { PageQueryDto, pagination } from '../../common/dto/pagination.dto';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PlainText, Trim } from '../../common/transformers';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { Role } from '../../generated/prisma/enums';
import { auditRead } from './audit.middleware';
import { AuditLogDto, AuditLogExportDto, AuditLogListExtrasDto } from './audit-logs.responses';

export class ListAuditLogsQueryDto extends PageQueryDto {
  override limit = 50;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ description: 'Part of the email of whoever made the request' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(254)
  actor?: string;

  @ApiPropertyOptional({ enum: Role, enumName: 'Role', description: 'The role they held' })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ description: 'Free text: part of the email or of the request path' })
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({ enum: ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'] })
  @IsOptional()
  @Trim()
  @IsIn(['POST', 'PUT', 'PATCH', 'DELETE', 'GET', 'post', 'put', 'patch', 'delete', 'get'])
  method?: string;

  @ApiPropertyOptional({ description: 'Part of the request path' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  path?: string;

  @ApiPropertyOptional({ description: 'Exactly this status' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(600)
  statusCode?: number;

  @ApiPropertyOptional({ description: 'This status or higher' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(600)
  statusMin?: number;

  @ApiPropertyOptional({ description: 'Below this status' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(600)
  statusMax?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: 'startDate must be a date.' })
  startDate?: Date;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: 'endDate must be a date.' })
  endDate?: Date;
}

/** The most rows one export returns. Beyond it the caller is told to narrow the filters. */
export const AUDIT_EXPORT_LIMIT = 5000;

/**
 * Routes that configure the platform itself. An admin's view of the log leaves out every entry
 * on them, whoever made the request.
 */
const SYSTEM_PATHS = ['/role-permissions', '/meetings/provider', '/system/'];

/** What an admin never receives about a request: where it came from and what sent it. */
const ADMIN_COLUMNS = {
  id: true,
  userId: true,
  userEmail: true,
  userRole: true,
  method: true,
  path: true,
  statusCode: true,
  duration: true,
  createdAt: true,
} satisfies Prisma.AuditLogSelect;

/**
 * The request log: who changed what, when and with what outcome.
 *
 * The super admin reads all of it. An admin reads a narrower view, enforced here in the query
 * and never left to the portal. Withheld from an admin:
 *  - every entry made by a super admin;
 *  - every entry whose path names a super admin's account (their user id);
 *  - every entry on a system route (roles and permissions, the meeting provider, system health);
 *  - `/auth/...` requests with no account on them (an attempt on an unknown address, a password
 *    reset, a rejected token): they cannot be told apart from a super admin's own. A sign-in
 *    that names its account is shown like any other entry, so an admin sees the sign-ins of
 *    everyone but a super admin;
 *  - the IP address and user agent of every entry.
 */
@ApiTags('audit-logs')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    summary:
      'List request audit entries, newest first, with outcome counts. Admins get a narrower view than the super admin, without IP addresses or user agents.',
  })
  @ApiPagedResponse(AuditLogDto, AuditLogListExtrasDto)
  async list(@Query() query: ListAuditLogsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const { base, where } = await this.filters(query, user);
    const count = (statusCode: Prisma.IntNullableFilter) =>
      this.prisma.auditLog.count({ where: { AND: [base, { statusCode }] } });
    const [logs, total, success, clientErrors, serverErrors] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        ...this.columns(user),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.prisma.auditLog.count({ where }),
      count({ gte: 200, lt: 300 }),
      count({ gte: 400, lt: 500 }),
      count({ gte: 500 }),
    ]);
    return paged(logs, pagination(query, total), {
      counts: { total, success, clientErrors, serverErrors },
    });
  }

  @Get('export')
  @ApiOperation({
    summary:
      'Every entry matching the list’s filters (paging ignored), newest first, up to the export limit. The same view as the list: admins get the narrower one. Each export is itself recorded in the audit log.',
  })
  @ApiOkResponse({ type: AuditLogExportDto })
  async export(
    @Query() query: ListAuditLogsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuditLogExportDto> {
    const { where } = await this.filters(query, user);
    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        ...this.columns(user),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: AUDIT_EXPORT_LIMIT,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    const truncated = total > logs.length;
    // The log names people and what they did, so taking it out in bulk is itself logged: who,
    // what they filtered by and how many rows went out. Never the rows.
    auditRead(res, {
      rows: logs.length,
      total,
      truncated,
      userId: query.userId,
      actor: query.actor,
      role: query.role,
      method: query.method?.toUpperCase(),
      path: query.path,
      search: query.search,
      statusCode: query.statusCode,
      statusMin: query.statusMin,
      statusMax: query.statusMax,
      startDate: query.startDate?.toISOString(),
      endDate: query.endDate?.toISOString(),
    });
    return { logs, total, limit: AUDIT_EXPORT_LIMIT, truncated };
  }

  /** An admin's rows carry no IP address or user agent; the super admin's carry everything. */
  private columns(user: AuthenticatedUser): { select?: typeof ADMIN_COLUMNS } {
    return user.role === Role.SUPER_ADMIN ? {} : { select: ADMIN_COLUMNS };
  }

  /**
   * `base` is the caller's view narrowed by everything except the status filter, so the outcome
   * counts cover all statuses; `where` adds the status.
   */
  private async filters(query: ListAuditLogsQueryDto, user: AuthenticatedUser) {
    const base: Prisma.AuditLogWhereInput = {
      AND: [
        await this.view(user),
        {
          ...(query.userId ? { userId: query.userId } : {}),
          ...(query.actor ? { userEmail: { contains: query.actor, mode: 'insensitive' } } : {}),
          ...(query.role ? { userRole: query.role } : {}),
          ...(query.method ? { method: query.method.toUpperCase() } : {}),
          ...(query.path ? { path: { contains: query.path } } : {}),
          ...(query.startDate || query.endDate
            ? { createdAt: { gte: query.startDate, lte: query.endDate } }
            : {}),
          ...(query.search
            ? {
                OR: [
                  { userEmail: { contains: query.search, mode: 'insensitive' } },
                  { path: { contains: query.search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
      ],
    };
    const where: Prisma.AuditLogWhereInput = {
      AND: [
        base,
        query.statusCode
          ? { statusCode: query.statusCode }
          : query.statusMin !== undefined || query.statusMax !== undefined
            ? { statusCode: { gte: query.statusMin, lt: query.statusMax } }
            : {},
      ],
    };
    return { base, where };
  }

  /** What the caller may see at all: everything for the super admin, less for an admin. */
  private async view(user: AuthenticatedUser): Promise<Prisma.AuditLogWhereInput> {
    if (user.role === Role.SUPER_ADMIN) return {};
    const superAdmins = await this.prisma.user.findMany({
      where: { role: Role.SUPER_ADMIN },
      select: { id: true },
    });
    const hidden = [...SYSTEM_PATHS, ...superAdmins.map((account) => account.id)];
    return {
      AND: [
        // A plain "not SUPER_ADMIN" would also drop rows with no role, so those are kept by name.
        { OR: [{ userRole: null }, { userRole: { not: Role.SUPER_ADMIN } }] },
        { NOT: { userId: null, path: { contains: '/auth/' } } },
        ...hidden.map((part) => ({ NOT: { path: { contains: part } } })),
      ],
    };
  }
}
