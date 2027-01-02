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
import { Public } from '../../common/decorators/public.decorator';
import { ADMIN_ROLES, Authenticated, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiPagedResponse } from '../../common/openapi/responses';
import { ApiNullResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import { MessageDto } from '../auth/dto/auth.responses';
import {
  CreateUserDto,
  ListUsersQueryDto,
  UpdateOwnProfileDto,
  UpdateRoleDto,
  UpdateStatusDto,
  UpdateUserDto,
  UploadAvatarDto,
} from './dto/users.dto';
import { RoleOptionDto, UserDto, UserListExtrasDto } from './dto/users.responses';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Public()
  @Get('roles')
  @ApiOperation({ summary: 'The roles a user can hold' })
  @ApiOkResponse({ type: [RoleOptionDto] })
  roles(): RoleOptionDto[] {
    return Object.values(Role).map((role) => ({ role, key: role.toLowerCase() }));
  }

  @Roles(...ADMIN_ROLES)
  @Get()
  @ApiOperation({ summary: 'List users, with counts per status' })
  @ApiPagedResponse(UserDto, UserListExtrasDto)
  async list(@Query() query: ListUsersQueryDto) {
    const result = await this.users.list(query);
    return paged(result.users, result.pagination, { counts: result.counts });
  }

  @Roles(...ADMIN_ROLES)
  @Post()
  @ApiOperation({
    summary:
      'Create a user. An admin can add trainers only. Staff and tutors are emailed a set-up link.',
  })
  @ApiCreatedResponse({ type: UserDto })
  create(@CurrentUser() actor: AuthenticatedUser, @Body() dto: CreateUserDto): Promise<UserDto> {
    return this.users.createAs(actor, dto);
  }

  @Authenticated()
  @Get('me')
  @ApiOperation({ summary: 'The signed-in user, with their profile picture' })
  @ApiOkResponse({ type: UserDto })
  me(@CurrentUser() user: AuthenticatedUser): Promise<UserDto> {
    return this.users.get(user.id);
  }

  @Authenticated()
  @Patch('me')
  @ApiOperation({
    summary: 'Change your own phone number. Nothing else on the account is yours to edit.',
  })
  @ApiOkResponse({ type: UserDto })
  updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateOwnProfileDto,
  ): Promise<UserDto> {
    return this.users.updateOwnPhone(user.id, dto.phone);
  }

  @Roles(...ADMIN_ROLES)
  @Get(':id')
  @ApiOperation({ summary: 'One user' })
  @ApiOkResponse({ type: UserDto })
  get(@Param('id', ParseId) id: string): Promise<UserDto> {
    return this.users.get(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a user (super admin)' })
  @ApiOkResponse({ type: UserDto })
  update(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateUserDto,
  ): Promise<UserDto> {
    return this.users.update(actor, id, dto);
  }

  @Patch(':id/role')
  @ApiOperation({ summary: "Change a user's role (super admin)" })
  @ApiOkResponse({ type: UserDto })
  updateRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateRoleDto,
  ): Promise<UserDto> {
    return this.users.updateRole(actor, id, dto.role);
  }

  @Roles(...ADMIN_ROLES)
  @Patch(':id/status')
  @ApiOperation({
    summary: 'Activate, deactivate or suspend a user. Admins cannot change admin accounts.',
  })
  @ApiOkResponse({ type: UserDto })
  updateStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateStatusDto,
  ): Promise<UserDto> {
    return this.users.updateStatus(actor, id, dto.status);
  }

  @Authenticated()
  @Post(':id/avatar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set a profile picture (your own, or as an admin anyone’s but another admin’s)',
  })
  @ApiOkResponse({ type: UserDto })
  uploadAvatar(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
    @Body() dto: UploadAvatarDto,
  ): Promise<UserDto> {
    return this.users.uploadAvatar(actor, id, dto);
  }

  @Authenticated()
  @Delete(':id/avatar')
  @ApiOperation({
    summary: 'Remove a profile picture (your own, or as an admin anyone’s but another admin’s)',
  })
  @ApiOkResponse({ type: UserDto })
  deleteAvatar(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
  ): Promise<UserDto> {
    return this.users.deleteAvatar(actor, id);
  }

  @Roles(...ADMIN_ROLES)
  @Post(':id/resend-invitation')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email a fresh account set-up link' })
  @ApiOkResponse({ type: MessageDto })
  async resendInvitation(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
  ): Promise<MessageDto> {
    await this.users.resendInvitation(actor, id);
    return { message: 'Invitation email resent successfully' };
  }

  @Delete(':id/permanent')
  @ApiOperation({
    summary:
      'Delete an account for good (super admin). Refused (409) while it is active or has history.',
  })
  @ApiNullResponse('Deleted')
  async erase(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
  ): Promise<null> {
    await this.users.remove(actor, id);
    return null;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Deactivate a user (super admin). The account is kept.' })
  @ApiOkResponse({ type: UserDto })
  remove(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseId) id: string,
  ): Promise<UserDto> {
    return this.users.deactivate(actor, id);
  }
}
