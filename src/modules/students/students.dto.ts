import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsEmail,
  IsEnum,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/dto/pagination.dto';
import { NormalizeEmail, PlainText, Trim } from '../../common/transformers';
import { MAX_BASE64_LENGTH, MAX_FILE_LABEL } from '../../common/utils/upload.util';
import { AttendanceStatus, ProgressStatus, StudentStatus } from '../../generated/prisma/enums';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

export class ListStudentsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: StudentStatus, enumName: 'StudentStatus' })
  @IsOptional()
  @IsEnum(StudentStatus)
  status?: StudentStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;

  @ApiPropertyOptional({ description: 'Student number, email or name (two characters or more)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(2, 200)
  search?: string;
}

export class StudentContactDto {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) name!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) relationship!: string;
  @ApiProperty() @Trim() @IsString() @Length(6, 20) phone!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(emptyToUndefined)
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(500) address?: string;
}

export class CreateStudentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() userId!: string;
  @ApiProperty() @PlainText() @IsString() @Length(3, 50) studentNumber!: string;
  @ApiProperty() @Type(() => Date) @IsDate() enrollmentDate!: Date;

  @ApiPropertyOptional({ enum: StudentStatus, enumName: 'StudentStatus' })
  @IsOptional()
  @IsEnum(StudentStatus)
  status?: StudentStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() graduationDate?: Date;
  @ApiPropertyOptional({ type: Object }) @IsOptional() @IsObject() extras?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [StudentContactDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => StudentContactDto)
  emergencyContacts?: StudentContactDto[];
}

export class UpdateStudentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(3, 50)
  studentNumber?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() enrollmentDate?: Date;

  @ApiPropertyOptional({ enum: StudentStatus, enumName: 'StudentStatus' })
  @IsOptional()
  @IsEnum(StudentStatus)
  status?: StudentStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Date)
  @IsDate()
  graduationDate?: Date | null;

  @ApiPropertyOptional({ type: Object, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  extras?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: [StudentContactDto],
    description: 'Replaces the contacts on file. The only part a student may change themselves.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => StudentContactDto)
  emergencyContacts?: StudentContactDto[];
}

export class ImportedStudentDto {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) firstName!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) lastName!: string;
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(254) email!: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(20) phone?: string;
  @ApiProperty({ description: 'The track’s name' })
  @PlainText()
  @IsString()
  @Length(1, 255)
  track!: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(20) gender?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(100) state?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() graduationDate?: Date;
}

export class ImportStudentsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() cohortId!: string;

  @ApiProperty({ type: [ImportedStudentDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportedStudentDto)
  students!: ImportedStudentDto[];
}

export class UploadStudentDocumentDto {
  @ApiProperty({ example: 'passport.pdf' })
  @PlainText()
  @IsString()
  @Length(1, 255)
  fileName!: string;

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

  @ApiPropertyOptional({ type: Object, description: '`type` names the kind of document' })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, string>;
}

export class GenerateIdCardDto {
  @ApiPropertyOptional({
    description: 'A photo as base64. Without one, the profile photo is used.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_BASE64_LENGTH + 200, { message: `The photo is larger than ${MAX_FILE_LABEL}.` })
  imageBase64?: string;
}

export class ListAttendanceQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() enrollmentId?: string;

  @ApiPropertyOptional({ enum: AttendanceStatus, enumName: 'AttendanceStatus' })
  @IsOptional()
  @IsEnum(AttendanceStatus)
  status?: AttendanceStatus;
}

export class CreateAttendanceDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() enrollmentId!: string;
  @ApiProperty() @Type(() => Date) @IsDate() sessionDate!: Date;

  @ApiProperty({ enum: AttendanceStatus, enumName: 'AttendanceStatus' })
  @IsEnum(AttendanceStatus)
  status!: AttendanceStatus;

  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(1000) notes?: string;
}

export class UpdateAttendanceDto {
  @ApiPropertyOptional({ enum: AttendanceStatus, enumName: 'AttendanceStatus' })
  @IsOptional()
  @IsEnum(AttendanceStatus)
  status?: AttendanceStatus;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @PlainText()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class ListProgressQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() enrollmentId?: string;

  @ApiPropertyOptional({ enum: ProgressStatus, enumName: 'ProgressStatus' })
  @IsOptional()
  @IsEnum(ProgressStatus)
  status?: ProgressStatus;
}

export class CreateProgressDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() enrollmentId!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) milestone!: string;

  @ApiProperty({ enum: ProgressStatus, enumName: 'ProgressStatus' })
  @IsEnum(ProgressStatus)
  status!: ProgressStatus;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  score?: number;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class UpdateProgressDto {
  @ApiPropertyOptional({ enum: ProgressStatus, enumName: 'ProgressStatus' })
  @IsOptional()
  @IsEnum(ProgressStatus)
  status?: ProgressStatus;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  @Max(100)
  score?: number | null;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class ImportResultDto {
  @ApiProperty() created!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty({ type: [Object] }) errors!: { email: string; reason: string }[];
}

export class IdCardDto {
  @ApiProperty({ description: 'The card as a page of HTML, ready to print' }) html!: string;
  @ApiProperty() studentNumber!: string;
}

export class RecheckResultDto {
  @ApiProperty() queued!: number;
  @ApiProperty() message!: string;
}
