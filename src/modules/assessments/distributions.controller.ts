import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  CreateDistributionDto,
  ListDistributionsQueryDto,
  LimitListQueryDto,
  UpdateDistributionDto,
} from './assessments.dto';
import { DistributionsService } from './distributions.service';
import {
  AssignmentListDto,
  DistributionDto,
  DistributionListDto,
  DistributionPublishedDto,
} from './assessments.responses';

@ApiTags('assessments')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('assessments/distributions')
export class DistributionsController {
  constructor(private readonly distributions: DistributionsService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary:
      'List distributions. Staff see all; anyone else sees open ones for the cohort they name.',
  })
  @ApiOkResponse({ type: DistributionListDto })
  list(
    @Query() query: ListDistributionsQueryDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<DistributionListDto> {
    return this.distributions.list(query, user);
  }

  @Post()
  @ApiOperation({ summary: 'Create a draft distribution of an assessment' })
  @ApiCreatedResponse({ type: DistributionDto })
  create(
    @Body() dto: CreateDistributionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DistributionDto> {
    return this.distributions.create(dto, user);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'One distribution. Without a staff sign-in: open ones only.' })
  @ApiOkResponse({ type: DistributionDto })
  get(
    @Param('id', ParseId) id: string,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<DistributionDto> {
    return this.distributions.get(id, user);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Change a distribution that is not closed' })
  @ApiOkResponse({ type: DistributionDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateDistributionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DistributionDto> {
    return this.distributions.update(id, dto, user);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Open a distribution and assign the cohort's students" })
  @ApiOkResponse({ type: DistributionPublishedDto })
  publish(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DistributionPublishedDto> {
    return this.distributions.publish(id, user);
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close a distribution: no new attempts can start' })
  @ApiOkResponse({ type: DistributionDto })
  close(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DistributionDto> {
    return this.distributions.close(id, user);
  }

  @Get(':id/assignments')
  @ApiOperation({ summary: 'Who was assigned, and how each of them did' })
  @ApiOkResponse({ type: AssignmentListDto })
  assignments(
    @Param('id', ParseId) id: string,
    @Query() query: LimitListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AssignmentListDto> {
    return this.distributions.assignments(id, query, user);
  }
}
