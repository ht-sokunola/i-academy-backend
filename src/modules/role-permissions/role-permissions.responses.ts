import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** The permission keys of each role. */
export class RolePermissionsDto {
  @ApiPropertyOptional({ type: [String] }) SUPER_ADMIN?: string[];
  @ApiPropertyOptional({ type: [String] }) ADMIN?: string[];
  @ApiPropertyOptional({ type: [String] }) TRAINER?: string[];
  @ApiPropertyOptional({ type: [String] }) TUTOR?: string[];
  @ApiPropertyOptional({ type: [String] }) STUDENT?: string[];
}

export class PermissionDto {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty() description!: string;
}

export class PermissionCategoryDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: [PermissionDto] }) permissions!: PermissionDto[];
}

export class PermissionCatalogueDto {
  @ApiProperty({ type: [PermissionCategoryDto] }) categories!: PermissionCategoryDto[];
}
