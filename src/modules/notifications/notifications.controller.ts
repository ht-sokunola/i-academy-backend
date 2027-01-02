import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Authenticated } from '../../common/decorators/roles.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PreferencesDto, PreferencesQueryDto, SavedPreferencesDto } from './notifications.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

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
      'Replace the email switches. The three former names are still accepted on input (deprecated); the answer uses the current names only.',
  })
  @ApiOkResponse({ type: SavedPreferencesDto })
  setPreferences(
    @Query() query: PreferencesQueryDto,
    @Body() dto: PreferencesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notifications.setPreferences(query.user_id, dto, user);
  }
}
