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
import { Authenticated, Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { ListQueryDto } from '../assessments/assessments.dto';
import {
  CreateNotificationDto,
  InboxQueryDto,
  PreferencesDto,
  PreferencesQueryDto,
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
    return this.notifications.received(query, user);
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
  @ApiOperation({ summary: 'Notification preferences: the caller’s, or anyone’s for an admin' })
  preferences(@Query() query: PreferencesQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.preferences(query.user_id, user);
  }

  @Authenticated()
  @Put('preferences')
  @ApiOperation({ summary: 'Replace notification preferences' })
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
  list(@Query() query: ListQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.list(query, user);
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
