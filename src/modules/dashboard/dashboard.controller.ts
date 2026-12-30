import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import { DashboardService } from './dashboard.service';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Roles(Role.STUDENT)
  @Get('student')
  @ApiOperation({ summary: 'The signed-in student’s attendance, progress, cohort and sessions' })
  student(@CurrentUser() user: AuthenticatedUser) {
    return this.dashboard.student(user);
  }

  @Roles(Role.TRAINER, Role.TUTOR)
  @Get('trainer')
  @ApiOperation({ summary: 'The cohorts and students of the tracks the signed-in person teaches' })
  trainer(@CurrentUser() user: AuthenticatedUser) {
    return this.dashboard.trainer(user);
  }

  @Roles(Role.SUPER_ADMIN)
  @Get('superadmin')
  @ApiOperation({ summary: 'Platform health: changes made, errors, accounts and email delivery' })
  superAdmin() {
    return this.dashboard.superAdmin();
  }

  @Roles(...ADMIN_ROLES)
  @Get()
  @ApiOperation({
    summary: 'The current cohort: its applications before it starts, its students after',
  })
  admin() {
    return this.dashboard.admin();
  }
}
