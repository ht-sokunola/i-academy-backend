import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../generated/prisma/enums';
import { SystemHealthService } from './system-health.service';
import { SystemHealthDto } from './system.responses';

/** The public liveness and readiness probes stay at `/health/*`; this is the detailed view. */
@ApiTags('system')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('system')
export class SystemController {
  constructor(private readonly health: SystemHealthService) {}

  @Get('health/detail')
  @ApiOperation({
    summary:
      'Database, Redis, queues, worker, migrations and which services are configured, by name. Super admin only. Never a secret or a connection string.',
  })
  @ApiOkResponse({ type: SystemHealthDto })
  detail(): Promise<SystemHealthDto> {
    return this.health.detail();
  }
}
