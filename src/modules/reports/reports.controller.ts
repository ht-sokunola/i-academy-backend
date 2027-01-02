import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { ReportsQueryDto } from './reports.dto';
import { ReportsService } from './reports.service';
import { ReportDto } from './reports.responses';

@ApiTags('reports')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Applications, progress, attendance and grades. Trainers and tutors get their own tracks.',
  })
  @ApiOkResponse({ type: ReportDto })
  get(@Query() query: ReportsQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<ReportDto> {
    return this.reports.get(query, user);
  }
}
