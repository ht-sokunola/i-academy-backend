import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { SortedPageQuery } from '../../../common/dto/sorting.dto';
import { NormalizeEmail, Trim } from '../../../common/transformers';
import { MAX_BASE64_LENGTH, MAX_FILE_LABEL } from '../../../common/utils/upload.util';
import { IsStrongPassword } from '../../../common/validators';
import { Role, UserStatus } from '../../../generated/prisma/enums';

export class ListUsersQueryDto extends SortedPageQuery([
  'name',
  'role',
  'status',
  'createdAt',
  'lastLogin',
]) {
  @ApiPropertyOptional({ enum: Role, enumName: 'Role' })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ enum: UserStatus, enumName: 'UserStatus' })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({ description: 'Matches email, first name or last name' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class CreateUserDto {
  @ApiProperty({ example: 'kemi.adebayo@example.com' })
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({
    description:
      'Optional. Staff and tutors are emailed a link to choose their own password either way.',
  })
  @IsOptional()
  @IsStrongPassword()
  password?: string;

  @ApiProperty({ enum: Role, enumName: 'Role' })
  @IsEnum(Role, { message: 'Choose a role.' })
  role!: Role;

  @ApiPropertyOptional({ enum: UserStatus, enumName: 'UserStatus', default: UserStatus.ACTIVE })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ description: 'Sets a new password and signs the user out everywhere' })
  @IsOptional()
  @IsStrongPassword()
  password?: string;

  @ApiPropertyOptional({ enum: Role, enumName: 'Role' })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ enum: UserStatus, enumName: 'UserStatus' })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({ type: String, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Trim()
  @IsString()
  @MaxLength(100)
  firstName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Trim()
  @IsString()
  @MaxLength(100)
  lastName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Trim()
  @IsString()
  @MaxLength(20)
  phone?: string | null;
}

export class UpdateOwnProfileDto {
  @ApiProperty({ type: String, nullable: true, description: 'Null clears it' })
  @ValidateIf((_, value) => value !== null)
  @Trim()
  @IsString()
  @Length(6, 20, { message: 'Enter a phone number of 6 to 20 characters.' })
  phone!: string | null;
}

export class UpdateRoleDto {
  @ApiProperty({ enum: Role, enumName: 'Role' })
  @IsEnum(Role, { message: 'Choose a role.' })
  role!: Role;
}

export class UpdateStatusDto {
  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' })
  @IsEnum(UserStatus, { message: 'Choose a status.' })
  status!: UserStatus;
}

export class UploadAvatarDto {
  @ApiProperty({ example: 'me.png' })
  @IsString()
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({ example: 'image/png' })
  @IsString()
  @MaxLength(100)
  contentType!: string;

  @ApiProperty({ description: `The image as base64, at most ${MAX_FILE_LABEL}` })
  @IsString()
  @MinLength(1, { message: 'Choose an image to upload.' })
  // Room for a `data:image/…;base64,` prefix.
  @MaxLength(MAX_BASE64_LENGTH + 100, { message: `The file is larger than ${MAX_FILE_LABEL}.` })
  base64Data!: string;
}
