import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsObject } from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../generated/prisma/enums';
import { RolePermissionsService } from './role-permissions.service';
import { PermissionCatalogueDto, RolePermissionsDto } from './role-permissions.responses';

export class UpdateRolePermissionsDto {
  /** Checked key by key in the service: role → list of permission keys. */
  @IsObject({ message: 'mappings object is required' })
  mappings!: Record<string, string[]>;
}

@ApiTags('role-permissions')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('role-permissions')
export class RolePermissionsController {
  constructor(private readonly service: RolePermissionsService) {}

  @Get()
  @ApiOperation({ summary: 'Permissions per role' })
  @ApiOkResponse({ type: RolePermissionsDto })
  getAll(): Promise<RolePermissionsDto> {
    return this.service.getAll();
  }

  @Get('meta')
  @ApiOperation({ summary: 'Every permission, grouped and described' })
  @ApiOkResponse({ type: PermissionCatalogueDto })
  meta(): PermissionCatalogueDto {
    return { categories: this.service.categories() };
  }

  @Put()
  @ApiOperation({ summary: 'Replace the permissions of the roles given' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['mappings'],
      properties: {
        mappings: {
          type: 'object',
          additionalProperties: { type: 'array', items: { type: 'string' } },
          example: { ADMIN: ['manage_applications', 'view_cohorts'] },
        },
      },
    },
  })
  @ApiOkResponse({ type: RolePermissionsDto })
  replace(@Body() dto: UpdateRolePermissionsDto): Promise<RolePermissionsDto> {
    return this.service.replace(dto.mappings);
  }
}
