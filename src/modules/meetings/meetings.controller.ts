import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  ADMIN_ROLES,
  Authenticated,
  Roles,
  STAFF_ROLES,
} from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { Role } from '../../generated/prisma/enums';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  AddParticipantDto,
  AttendanceOverviewQueryDto,
  AttendanceSettingsDto,
  CancelMeetingQueryDto,
  CreateMeetingDto,
  ListMeetingsQueryDto,
  MarkAttendanceQueryDto,
  ProviderSettingsDto,
  UpdateMeetingDto,
} from './meetings.dto';
import { MeetingsService } from './meetings.service';

@ApiTags('meetings')
@ApiBearerAuth()
@Controller('meetings')
export class MeetingsController {
  constructor(private readonly meetings: MeetingsService) {}

  // ── Provider setup ─────────────────────────────────────────────────────────
  // Admins can see which provider is in use; only the super admin can change meeting settings.

  @Roles(...ADMIN_ROLES)
  @Get('provider')
  @ApiOperation({ summary: 'The chosen meeting provider and what is set up for each' })
  provider() {
    return this.meetings.providerSettings();
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('provider')
  @ApiOperation({ summary: 'Choose Zoom, Google Meet or Teams, and save its credentials' })
  saveProvider(@Body() dto: ProviderSettingsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.saveProviderSettings(dto, user);
  }

  @Roles(Role.SUPER_ADMIN)
  @Post('provider/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check the active provider’s saved credentials still work' })
  testProvider() {
    return this.meetings.testProvider();
  }

  // ── Attendance rules ───────────────────────────────────────────────────────

  @Roles(...STAFF_ROLES)
  @Get('attendance-settings')
  @ApiOperation({ summary: 'The attendance rules every meeting starts from' })
  globalSettings() {
    return this.meetings.globalSettings();
  }

  @Roles(Role.SUPER_ADMIN)
  @Put('attendance-settings')
  @ApiOperation({ summary: 'Change the attendance rules for every meeting' })
  saveGlobalSettings(@Body() dto: AttendanceSettingsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.saveGlobalSettings(dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Get('attendance-settings/:id')
  @ApiOperation({ summary: 'One meeting’s attendance rules, with its overrides applied' })
  meetingSettings(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.meetingSettings(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Put('attendance-settings/:id')
  @ApiOperation({ summary: 'Override attendance rules for one meeting' })
  saveMeetingSettings(
    @Param('id', ParseId) id: string,
    @Body() dto: AttendanceSettingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.saveMeetingSettings(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Delete('attendance-settings/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Drop one meeting’s overrides' })
  clearMeetingSettings(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.clearMeetingSettings(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Post('attendance-recompute/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-judge attendance from join and leave times' })
  recompute(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.recompute(id, user);
  }

  // ── Lists (declared before `:id`) ──────────────────────────────────────────

  @Authenticated()
  @Get()
  @ApiOperation({ summary: 'Meetings the caller may see, newest first' })
  list(@Query() query: ListMeetingsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.list(query, user, 'all');
  }

  @Authenticated()
  @Get('me')
  @ApiOperation({ summary: 'Meetings the caller organised or is invited to' })
  mine(@Query() query: ListMeetingsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.list(query, user, 'mine');
  }

  @Authenticated()
  @Get('upcoming')
  @ApiOperation({ summary: 'Meetings that have not ended, soonest first' })
  upcoming(@Query() query: ListMeetingsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.list(query, user, 'upcoming');
  }

  @Authenticated()
  @Get('cohort/:cohortId')
  @ApiOperation({ summary: 'One cohort’s meetings, limited to what the caller may see' })
  forCohort(
    @Param('cohortId', ParseId) cohortId: string,
    @Query() query: ListMeetingsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.list(query, user, 'all', cohortId);
  }

  @Roles(...STAFF_ROLES)
  @Get('attendance/overview')
  @ApiOperation({
    summary:
      'Attendance across the meetings the caller may see: figures, who is below the minimum, and the sessions',
  })
  attendanceOverview(
    @Query() query: AttendanceOverviewQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.attendanceOverview(query, user);
  }

  // ── One meeting ────────────────────────────────────────────────────────────

  @Roles(...STAFF_ROLES)
  @Post()
  @ApiOperation({ summary: 'Schedule a meeting on the chosen provider' })
  create(@Body() dto: CreateMeetingDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.create(dto, user, false);
  }

  @Roles(...STAFF_ROLES)
  @Post('adhoc')
  @ApiOperation({ summary: 'Start a meeting now' })
  createAdhoc(@Body() dto: CreateMeetingDto, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.create(dto, user, true);
  }

  @Authenticated()
  @Get(':id')
  @ApiOperation({ summary: 'One meeting, with its join link' })
  get(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.get(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Put(':id')
  @ApiOperation({ summary: 'Rename a meeting, change its description, or reschedule it' })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateMeetingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.update(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Delete(':id/permanent')
  @ApiOperation({ summary: 'Delete a cancelled meeting that has no attendance (409 otherwise)' })
  async remove(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<null> {
    await this.meetings.remove(id, user);
    return null;
  }

  @Roles(...STAFF_ROLES)
  @Delete(':id')
  @ApiOperation({ summary: 'Cancel a meeting here and on the provider' })
  cancel(
    @Param('id', ParseId) id: string,
    @Query() query: CancelMeetingQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.cancel(id, user, query.reason);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/participants')
  @ApiOperation({ summary: 'Who is invited' })
  participants(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.participants(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Post(':id/participants')
  @ApiOperation({ summary: 'Invite one more person' })
  addParticipant(
    @Param('id', ParseId) id: string,
    @Body() dto: AddParticipantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.addParticipant(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Delete(':id/participants/:email')
  @ApiOperation({ summary: 'Remove someone from the invite list' })
  removeParticipant(
    @Param('id', ParseId) id: string,
    @Param('email') email: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.removeParticipant(id, email, user);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/attendance')
  @ApiOperation({ summary: 'Attendance, person by person' })
  attendance(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.attendance(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/attendance/summary')
  @ApiOperation({ summary: 'Attendance totals' })
  attendanceSummary(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.attendanceSummary(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Post(':id/attendance/sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pull join and leave times from Zoom or Teams, then re-judge' })
  syncAttendance(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.meetings.syncAttendance(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Put(':id/attendance/:email')
  @ApiOperation({ summary: 'Mark one person present or absent, or record their times' })
  markAttendance(
    @Param('id', ParseId) id: string,
    @Param('email') email: string,
    @Query() query: MarkAttendanceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.meetings.markAttendance(id, email, query, user);
  }
}
