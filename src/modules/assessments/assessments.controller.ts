import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  GenerateAssessmentDto,
  ListAssessmentsQueryDto,
  ListScoresQueryDto,
} from './assessments.dto';
import { AssessmentsService } from './assessments.service';
import { isStaff } from './distributions.controller';

/** Registered after the distribution and session controllers, so `:id` never shadows their paths. */
@ApiTags('assessments')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('assessments')
export class AssessmentsController {
  constructor(private readonly assessments: AssessmentsService) {}

  @Get()
  @ApiOperation({ summary: 'List assessments (without their questions)' })
  list(@Query() query: ListAssessmentsQueryDto) {
    return this.assessments.list(query);
  }

  @Post('generate')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Ask for a new assessment; poll the task until it is ready' })
  generate(@Body() dto: GenerateAssessmentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.assessments.generate(dto, user.id);
  }

  @Public()
  @Get('task/:taskId')
  @ApiOperation({ summary: 'Progress of a generation, publication or marking task' })
  task(@Param('taskId', ParseId) taskId: string) {
    return this.assessments.task(taskId);
  }

  @Get('scores/all')
  @ApiOperation({ summary: 'Every score, with the average and pass rate of the filtered set' })
  allScores(@Query() query: ListScoresQueryDto) {
    return this.assessments.allScores(query);
  }

  @Get('score/:assessmentId')
  @ApiOperation({ summary: 'The latest score recorded for an assessment' })
  latestScore(@Param('assessmentId', ParseId) assessmentId: string) {
    return this.assessments.latestScore(assessmentId);
  }

  @Get(':id/scores')
  @ApiOperation({ summary: 'The scores recorded for an assessment' })
  scores(@Param('id', ParseId) id: string, @Query() query: ListScoresQueryDto) {
    return this.assessments.scoresFor(id, query);
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'One assessment. Staff get the questions and answers; anyone else the outline only.',
  })
  get(@Param('id', ParseId) id: string, @OptionalUser() user: AuthenticatedUser | null) {
    return this.assessments.get(id, isStaff(user));
  }
}
