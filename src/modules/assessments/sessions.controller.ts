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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Authenticated, Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  ListEventsQueryDto,
  LogEventDto,
  MyAssignmentsQueryDto,
  SaveAnswersDto,
  StartSessionDto,
  SubmitAssessmentDto,
  SubmitSessionDto,
} from './assessments.dto';
import { SessionsService } from './sessions.service';

/** Starting and submitting are open to applicants without an account, so they are rate limited. */
const TAKING = { default: { limit: 20, ttl: 60_000 } };
/** Autosave and proctoring events arrive steadily throughout an attempt. */
const DURING = { default: { limit: 240, ttl: 60_000 } };

/**
 * Taking an assessment. These routes are public because applicants have no account: an
 * applicant proves who they are with their application id and email when they start, and from
 * then on with the session id they were given.
 */
@ApiTags('assessments')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('assessments')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Public()
  @Throttle(TAKING)
  @Post('sessions/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start an attempt, or pick up the one already running, and get its questions',
  })
  start(@Body() dto: StartSessionDto, @OptionalUser() user: AuthenticatedUser | null) {
    return this.sessions.start(dto, user);
  }

  @Public()
  @Throttle(DURING)
  @Put('sessions/:id/answers')
  @ApiOperation({ summary: 'Save answers so far' })
  saveAnswers(
    @Param('id', ParseId) id: string,
    @Body() dto: SaveAnswersDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ) {
    return this.sessions.saveAnswers(id, dto.answers, user);
  }

  @Public()
  @Throttle(TAKING)
  @Post('sessions/:id/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit an attempt for marking' })
  submitSession(
    @Param('id', ParseId) id: string,
    @Body() dto: SubmitSessionDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ) {
    return this.sessions.submit(id, dto.answers, user);
  }

  @Public()
  @Throttle(DURING)
  @Get('sessions/:id')
  @ApiOperation({ summary: 'Where an attempt stands, and its score once marked' })
  status(@Param('id', ParseId) id: string, @OptionalUser() user: AuthenticatedUser | null) {
    return this.sessions.status(id, user);
  }

  @Public()
  @Throttle(DURING)
  @Post('sessions/:id/events')
  @ApiOperation({ summary: 'Record a proctoring event during an attempt' })
  logEvent(
    @Param('id', ParseId) id: string,
    @Body() dto: LogEventDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ) {
    return this.sessions.logEvent(id, dto.event_type, dto.event_data, user);
  }

  @Get('sessions/:id/events')
  @ApiOperation({ summary: 'The proctoring events of an attempt' })
  events(
    @Param('id', ParseId) id: string,
    @Query() query: ListEventsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sessions.events(id, user, query.event_type);
  }

  @Get('sessions/:id/summary')
  @ApiOperation({ summary: 'Violations and integrity score of an attempt' })
  summary(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.summary(id, user);
  }

  @Public()
  @Throttle(TAKING)
  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit an attempt for marking (session id in the body)' })
  async submit(@Body() dto: SubmitAssessmentDto, @OptionalUser() user: AuthenticatedUser | null) {
    const result = await this.sessions.submit(dto.session_id, dto.answers, user, dto.assessment_id);
    return {
      assessment_id: result.assessment_id,
      session_id: result.session_id,
      status: result.status,
      task_id: result.task_id,
      message: result.message,
    };
  }

  @Authenticated()
  @Get('my-assignments')
  @ApiOperation({ summary: 'The assessments assigned to the signed-in person' })
  myAssignments(@Query() query: MyAssignmentsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.myAssignments(user, query);
  }

  // Two segments, so it cannot be read as `assessments/:id`; that controller is also
  // registered after this one.
  @Authenticated()
  @Get('my-assignments/:id')
  @ApiOperation({ summary: 'One assessment assigned to the signed-in person' })
  myAssignment(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sessions.myAssignment(user, id);
  }
}
