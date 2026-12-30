import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PageQueryDto, pagination } from '../../common/dto/pagination.dto';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { Trim } from '../../common/transformers';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { Role } from '../../generated/prisma/enums';

export class ListAuditLogsQueryDto extends PageQueryDto {
  override limit = 50;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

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

/** The request log for the super admin: who changed what, when and with what outcome. */
@ApiTags('audit-logs')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'List request audit entries, newest first, with outcome counts' })
  async list(@Query() query: ListAuditLogsQueryDto) {
    // Everything except the status filter: the outcome counts cover all statuses.
    const base: Prisma.AuditLogWhereInput = {
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.method ? { method: query.method.toUpperCase() } : {}),
      ...(query.path ? { path: { contains: query.path } } : {}),
      ...(query.startDate || query.endDate
        ? { createdAt: { gte: query.startDate, lte: query.endDate } }
        : {}),
    };
    const where: Prisma.AuditLogWhereInput = {
      ...base,
      ...(query.statusCode
        ? { statusCode: query.statusCode }
        : query.statusMin !== undefined || query.statusMax !== undefined
          ? { statusCode: { gte: query.statusMin, lt: query.statusMax } }
          : {}),
    };
    const count = (statusCode: Prisma.IntNullableFilter) =>
      this.prisma.auditLog.count({ where: { ...base, statusCode } });
    const [logs, total, success, clientErrors, serverErrors] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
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
}
