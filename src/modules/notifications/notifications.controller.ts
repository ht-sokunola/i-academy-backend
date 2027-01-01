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
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Authenticated, Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  CreateNotificationDto,
  InboxQueryDto,
  NotificationListQueryDto,
  PreferencesDto,
  PreferencesQueryDto,
  RecipientCountDto,
  SavedPreferencesDto,
  withPageSize,
} from './notifications.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  // ── The caller's own inbox and preferences (declared before `:id`) ─────────

  @Authenticated()
  @Get('me')
  @ApiOperation({
    summary: 'Notifications sent to the caller, newest first, with the unread count',
  })
  received(@Query() query: InboxQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.received(withPageSize(query), user);
  }

  @Authenticated()
  @Get('me/unread-count')
  @ApiOperation({ summary: 'How many the caller has not read' })
  unreadCount(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.unreadCount(user);
  }

  @Authenticated()
  @Post('me/read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark everything in the caller’s inbox as read' })
  markAllRead(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markAllRead(user);
  }

  @Authenticated()
  @Post('me/:id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one of the caller’s notifications as read' })
  markRead(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markRead(id, user);
  }

  @Authenticated()
  @Get('preferences')
  @ApiOperation({
    summary:
      'Which optional emails a person gets: the caller’s, or anyone’s for an admin. Defaults if never saved.',
  })
  @ApiOkResponse({ type: SavedPreferencesDto })
  preferences(@Query() query: PreferencesQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.preferences(query.user_id, user);
  }

  @Authenticated()
  @Put('preferences')
  @ApiOperation({
    summary:
      'Replace the email switches. The four former names are still accepted on input (deprecated); the answer uses the current names only.',
  })
  @ApiOkResponse({ type: SavedPreferencesDto })
  setPreferences(
    @Query() query: PreferencesQueryDto,
    @Body() dto: PreferencesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notifications.setPreferences(query.user_id, dto, user);
  }

  // ── Written by staff ───────────────────────────────────────────────────────

  @Roles(...STAFF_ROLES)
  @Get()
  @ApiOperation({
    summary: 'Notifications written: all for admins, their own for trainers and tutors',
  })
  list(@Query() query: NotificationListQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.list(withPageSize(query), user);
  }

  @Roles(...STAFF_ROLES)
  @Post()
  @ApiOperation({ summary: 'Write a notification; it is a draft until sent' })
  create(@Body() dto: CreateNotificationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.create(dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id')
  @ApiOperation({ summary: 'One notification with its delivery and read counts' })
  get(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.get(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Get(':id/recipients/count')
  @ApiOperation({
    summary:
      'How many people a draft would reach if the caller sent it now (the same audience the send uses); for a sent one, how many it reached',
  })
  @ApiOkResponse({ type: RecipientCountDto })
  recipientCount(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<RecipientCountDto> {
    return this.notifications.recipientCount(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deliver a draft to its recipients’ inboxes, once' })
  send(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.send(id, user);
  }

  @Roles(...STAFF_ROLES)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete a notification and remove it from every inbox' })
  remove(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.remove(id, user);
  }
}
