import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, UserStatus } from '../../../generated/prisma/enums';

export class UserProfileDto {
  @ApiPropertyOptional() phone?: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: Role, enumName: 'Role' }) role!: Role;
  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' }) status!: UserStatus;
  @ApiPropertyOptional() firstName?: string;
  @ApiPropertyOptional() lastName?: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Signed link to the profile picture, valid for 15 minutes',
  })
  avatarUrl!: string | null;
  @ApiPropertyOptional({ type: UserProfileDto }) profile?: UserProfileDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastLogin!: string | null;
}

export class UserCountsDto {
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() pending!: number;
}

export class RoleOptionDto {
  @ApiProperty({ enum: Role, enumName: 'Role' }) role!: Role;
  @ApiProperty({ example: 'super_admin' }) key!: string;
}

export class UserListExtrasDto {
  @ApiProperty({ type: UserCountsDto }) counts!: UserCountsDto;
}
