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
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles, STAFF_ROLES } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiNullResponse, ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import {
  CreateResourceDto,
  ListResourcesQueryDto,
  UpdateResourceDto,
  UploadedResourceFileDto,
  UploadResourceFileDto,
} from './resources.dto';
import { ResourcesService } from './resources.service';
import { ResourceDto } from './resources.responses';

/**
 * Course material for a track. Admins reach every track, trainers and tutors the tracks they
 * teach, students the published material of their own track.
 */
@ApiTags('resources')
@ApiBearerAuth()
@Roles(...STAFF_ROLES)
@Controller('resources')
export class ResourcesController {
  constructor(private readonly resources: ResourcesService) {}

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('upload')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Store a file for a track, before creating the resource that uses it' })
  @ApiOkResponse({ type: UploadedResourceFileDto })
  upload(
    @Body() dto: UploadResourceFileDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UploadedResourceFileDto> {
    return this.resources.upload(dto, user);
  }

  @Roles(...STAFF_ROLES, Role.STUDENT)
  @Get()
  @ApiOperation({ summary: 'List course material' })
  @ApiPagedResponse(ResourceDto)
  async list(@Query() query: ListResourcesQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.resources.list(query, user);
    return paged(result.resources, result.pagination);
  }

  @Post()
  @ApiOperation({ summary: 'Add a resource to a track' })
  @ApiCreatedResponse({ type: ResourceDto })
  create(
    @Body() dto: CreateResourceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ResourceDto> {
    return this.resources.create(dto, user);
  }

  @Roles(...STAFF_ROLES, Role.STUDENT)
  @Get(':id')
  @ApiOperation({ summary: 'One resource' })
  @ApiOkResponse({ type: ResourceDto })
  get(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ResourceDto> {
    return this.resources.get(id, user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a resource' })
  @ApiOkResponse({ type: ResourceDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateResourceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ResourceDto> {
    return this.resources.update(id, dto, user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Remove a resource and its file' })
  @ApiNullResponse('Removed')
  async remove(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<null> {
    await this.resources.remove(id, user);
    return null;
  }
}
