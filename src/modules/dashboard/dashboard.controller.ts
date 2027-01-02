import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import { DashboardService } from './dashboard.service';
import {
  ApplicationsDashboardDto,
  CohortDashboardDto,
  StudentDashboardDto,
  SuperAdminDashboardDto,
  TrainerDashboardDto,
} from './dashboard.responses';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Roles(Role.STUDENT)
  @Get('student')
  @ApiOperation({ summary: 'The signed-in student’s attendance, progress, cohort and sessions' })
  @ApiOkResponse({ type: StudentDashboardDto })
  student(@CurrentUser() user: AuthenticatedUser): Promise<StudentDashboardDto> {
    return this.dashboard.student(user);
  }

  @Roles(Role.TRAINER, Role.TUTOR)
  @Get('trainer')
  @ApiOperation({ summary: 'The cohorts and students of the tracks the signed-in person teaches' })
  @ApiOkResponse({ type: TrainerDashboardDto })
  trainer(@CurrentUser() user: AuthenticatedUser): Promise<TrainerDashboardDto> {
    return this.dashboard.trainer(user);
  }

  @Roles(Role.SUPER_ADMIN)
  @Get('superadmin')
  @ApiOperation({ summary: 'Platform health: changes made, errors, accounts and email delivery' })
  @ApiOkResponse({ type: SuperAdminDashboardDto })
  superAdmin(): Promise<SuperAdminDashboardDto> {
    return this.dashboard.superAdmin();
  }

  @Roles(...ADMIN_ROLES)
  @Get()
  @ApiOperation({
    summary: 'The current cohort: its applications before it starts, its students after',
  })
  @ApiExtraModels(CohortDashboardDto, ApplicationsDashboardDto)
  @ApiOkResponse({
    schema: {
      oneOf: [
        { $ref: getSchemaPath(CohortDashboardDto) },
        { $ref: getSchemaPath(ApplicationsDashboardDto) },
      ],
    },
  })
  admin(): Promise<CohortDashboardDto | ApplicationsDashboardDto> {
    return this.dashboard.admin();
  }
}
