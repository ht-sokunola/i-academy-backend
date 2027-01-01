import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  GenerateAssessmentDto,
  ListAssessmentsQueryDto,
  ListPersonResultsQueryDto,
  ListResultsQueryDto,
  ListScoresQueryDto,
} from './assessments.dto';
import { AssessmentResultsService } from './assessment-results.service';
import { AssessmentsService } from './assessments.service';

/** Each generation is a paid call to the question writer; nobody needs more than a few a minute. */
const GENERATING = { default: { limit: 10, ttl: 60_000 } };

/** Registered after the distribution and session controllers, so `:id` never shadows their paths. */
@ApiTags('assessments')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('assessments')
export class AssessmentsController {
  constructor(
    private readonly assessments: AssessmentsService,
    private readonly results: AssessmentResultsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List assessments (without their questions)' })
  list(@Query() query: ListAssessmentsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.assessments.list(query, user);
  }

  @Throttle(GENERATING)
  @Post('generate')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Ask for a new assessment; poll the task until it is ready' })
  generate(@Body() dto: GenerateAssessmentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.assessments.generate(dto, user);
  }

  @Throttle(GENERATING)
  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Write the questions again after a generation failed' })
  retry(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.assessments.retry(id, user);
  }

  @Public()
  @Get('task/:taskId')
  @ApiOperation({ summary: 'Progress of a generation, publication or marking task' })
  task(@Param('taskId', ParseId) taskId: string) {
    return this.assessments.task(taskId);
  }

  @Get('scores/all')
  @ApiOperation({ summary: 'Every score, with the average and pass rate of the filtered set' })
  allScores(@Query() query: ListScoresQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.assessments.allScores(query, user);
  }

  @Get('results')
  @ApiOperation({ summary: 'How each distribution of each assessment went, once it has a result' })
  async listResults(@Query() query: ListResultsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const { results, pagination, summary } = await this.results.list(query, user);
    return paged(results, pagination, { summary });
  }

  @Get('results/:distributionId')
  @ApiOperation({ summary: 'Each person’s result on one distribution' })
  async listPeople(
    @Param('distributionId', ParseId) distributionId: string,
    @Query() query: ListPersonResultsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { people, pagination } = await this.results.people(distributionId, query, user);
    return paged(people, pagination);
  }

  @Get('score/:assessmentId')
  @ApiOperation({ summary: 'The latest score recorded for an assessment' })
  latestScore(
    @Param('assessmentId', ParseId) assessmentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.assessments.latestScore(assessmentId, user);
  }

  @Get(':id/scores')
  @ApiOperation({ summary: 'The scores recorded for an assessment' })
  scores(
    @Param('id', ParseId) id: string,
    @Query() query: ListScoresQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.assessments.scoresFor(id, query, user);
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'One assessment. Staff get the questions and answers; anyone else the outline only.',
  })
  get(@Param('id', ParseId) id: string, @OptionalUser() user: AuthenticatedUser | null) {
    return this.assessments.get(id, user);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete an assessment for good. Refused (409) while it is being written or open, or once taken.',
  })
  async remove(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<null> {
    await this.assessments.remove(id, user);
    return null;
  }
}
