import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { ADMIN_ROLES, Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiNullResponse, ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  CloseExpiredDto,
  CohortDto,
  CreateCohortDto,
  ListCohortsQueryDto,
  ListCohortStudentsQueryDto,
  MarkTaughtDto,
  TrackProgressDto,
  UpdateCohortDto,
} from './cohorts.dto';
import { CohortsService } from './cohorts.service';
import { SyllabusProgressService } from './syllabus-progress.service';
import { StudentSummaryDto } from '../students/students.responses';

@ApiTags('cohorts')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('cohorts')
export class CohortsController {
  constructor(
    private readonly cohorts: CohortsService,
    private readonly progress: SyllabusProgressService,
  ) {}

  @Roles(...STAFF_ROLES)
  @Get()
  @ApiOperation({ summary: 'List cohorts. Trainers and tutors see the ones they teach in.' })
  @ApiPagedResponse(CohortDto)
  async list(@Query() query: ListCohortsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.cohorts.list(query, user);
    return paged(result.cohorts, result.pagination);
  }

  @Post()
  @ApiOperation({
    summary:
      'Create a cohort. Making it active while another is needs completeActiveCohort: true (409 ACTIVE_COHORT_EXISTS without it), from a super admin if the active one has not reached its end date (403).',
  })
  @ApiCreatedResponse({ type: CohortDto })
  create(@Body() dto: CreateCohortDto, @CurrentUser() user: AuthenticatedUser): Promise<CohortDto> {
    return this.cohorts.create(dto, user);
  }

  @Post('close-expired-applications')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Stop applications for cohorts past their closing date now (it also runs by itself)',
  })
  @ApiOkResponse({ type: CloseExpiredDto })
  async closeExpired(): Promise<CloseExpiredDto> {
    return { closedCount: await this.cohorts.closeExpiredApplications() };
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/students')
  @ApiOperation({ summary: 'The students of a cohort, for its staff' })
  @ApiPagedResponse(StudentSummaryDto)
  async students(
    @Param('id', ParseId) id: string,
    @Query() query: ListCohortStudentsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const result = await this.cohorts.listStudents(id, query, user);
    return paged(result.students, result.pagination);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/syllabus')
  @ApiOperation({ summary: 'What the cohort has been taught. Tutors see the tracks they teach.' })
  @ApiOkResponse({ type: [TrackProgressDto] })
  syllabus(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TrackProgressDto[]> {
    return this.progress.list(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Put(':id/syllabus/:trackId')
  @ApiOperation({ summary: 'Mark a syllabus item as taught to a running cohort, or not taught' })
  @ApiOkResponse({ type: [TrackProgressDto] })
  markTaught(
    @Param('id', ParseId) id: string,
    @Param('trackId', ParseId) trackId: string,
    @Body() dto: MarkTaughtDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TrackProgressDto[]> {
    return this.progress.mark(id, trackId, dto, user);
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'One cohort. Without a staff sign-in: what an applicant needs, and no drafts.',
  })
  @ApiOkResponse({ type: CohortDto })
  get(
    @Param('id', ParseId) id: string,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<CohortDto> {
    return this.cohorts.get(id, user);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Change a cohort. Making it active while another is needs completeActiveCohort: true (409 ACTIVE_COHORT_EXISTS without it). Before its end date, only a super admin can end an active cohort (403).',
  })
  @ApiOkResponse({ type: CohortDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateCohortDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CohortDto> {
    return this.cohorts.update(id, dto, user);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a cohort for good. Refused (409) while it is active, taking applications or in use.',
  })
  @ApiNullResponse('Deleted')
  async remove(@Param('id', ParseId) id: string): Promise<null> {
    await this.cohorts.remove(id);
    return null;
  }
}
