import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDate,
  IsEmail,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { NormalizeEmail, PlainText, Trim } from '../../common/transformers';
import { stripHtml } from '../../common/utils/sanitize.util';
import { MAX_BASE64_LENGTH, MAX_FILE_LABEL } from '../../common/utils/upload.util';
import { TutorDocumentCategory, TutorStatus } from '../../generated/prisma/enums';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

export class ListTutorsQueryDto extends SortedPageQuery([
  'name',
  'yearsExperience',
  'status',
  'createdAt',
]) {
  @ApiPropertyOptional({ enum: TutorStatus, enumName: 'TutorStatus' })
  @IsOptional()
  @IsEnum(TutorStatus)
  status?: TutorStatus;

  @ApiPropertyOptional({ example: 'Africa/Lagos' })
  @IsOptional()
  @IsString()
  @Length(2, 64)
  timezone?: string;

  @ApiPropertyOptional({ description: 'Email, name, headline or bio (two characters or more)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(2, 200)
  search?: string;
}

export class AvailabilitySlotDto {
  @ApiProperty({ minimum: 0, maximum: 6, description: '0 is Sunday' })
  @IsInt()
  @Min(0)
  @Max(6)
  dayOfWeek!: number;

  @ApiProperty({ example: '09:00' })
  @IsString()
  @Matches(TIME, { message: 'Use the 24-hour form HH:MM.' })
  startTime!: string;

  @ApiProperty({ example: '13:30' })
  @IsString()
  @Matches(TIME, { message: 'Use the 24-hour form HH:MM.' })
  endTime!: string;

  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(200) note?: string;
}

class TutorProfileFields {
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(5000) bio?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(160) headline?: string;

  @ApiPropertyOptional({ example: 'Africa/Lagos' })
  @IsOptional()
  @IsString()
  @Length(2, 64)
  timezone?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  yearsExperience?: number;

  @ApiPropertyOptional({ enum: TutorStatus, enumName: 'TutorStatus' })
  @IsOptional()
  @IsEnum(TutorStatus)
  status?: TutorStatus;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((item: unknown) => (typeof item === 'string' ? stripHtml(item) : item))
      : value,
  )
  @IsString({ each: true })
  @Length(2, 80, { each: true })
  specialties?: string[];
}

export class CreateTutorDto extends TutorProfileFields {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;

  @ApiProperty() @PlainText() @IsString() @Length(1, 100) firstName!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 100) lastName!: string;
  @ApiPropertyOptional() @IsOptional() @Trim() @IsString() @Length(6, 20) phone?: string;

  @ApiPropertyOptional({ type: [AvailabilitySlotDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AvailabilitySlotDto)
  availability?: AvailabilitySlotDto[];
}

export class UpdateTutorDto extends TutorProfileFields {
  @ApiPropertyOptional()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @Length(1, 100) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @Length(1, 100) lastName?: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Null removes the number' })
  @IsOptional()
  @Trim()
  @IsString()
  @Length(6, 20)
  phone?: string | null;
}

export class UpdateAvailabilityDto {
  @ApiProperty({ type: [AvailabilitySlotDto], description: 'Replaces the whole week' })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AvailabilitySlotDto)
  availability!: AvailabilitySlotDto[];
}

export class UploadTutorDocumentDto {
  @ApiProperty({ example: 'nda.pdf' }) @PlainText() @IsString() @Length(1, 255) fileName!: string;

  @ApiPropertyOptional({ example: 'application/pdf' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  contentType?: string;

  @ApiProperty({ description: `The file as base64, at most ${MAX_FILE_LABEL}` })
  @IsString()
  @MinLength(1, { message: 'Choose a file to upload.' })
  @MaxLength(MAX_BASE64_LENGTH + 200, { message: `The file is larger than ${MAX_FILE_LABEL}.` })
  base64Data!: string;

  @ApiPropertyOptional({ enum: TutorDocumentCategory, enumName: 'TutorDocumentCategory' })
  @IsOptional()
  @IsEnum(TutorDocumentCategory)
  category?: TutorDocumentCategory;

  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() expiresAt?: Date;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, string>;
}
