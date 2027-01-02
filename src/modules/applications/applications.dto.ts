import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  type ValidationOptions,
} from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { NormalizeEmail, PlainText, Trim } from '../../common/transformers';
import { stripHtml } from '../../common/utils/sanitize.util';
import { MAX_BASE64_LENGTH, MAX_FILE_LABEL } from '../../common/utils/upload.util';
import { ApplicationStatus } from '../../generated/prisma/enums';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

const MAX_ANSWER_LENGTH = 10_000;
const MAX_CHOICES = 100;

/** An answer is text, or a list of chosen values for a multi-select field. */
function IsAnswer(options?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) =>
    registerDecorator({
      name: 'isAnswer',
      target: target.constructor,
      propertyName: propertyName as string,
      options: {
        message: 'An answer must be text, or a list of chosen values.',
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          if (typeof value === 'string') return value.length <= MAX_ANSWER_LENGTH;
          return (
            Array.isArray(value) &&
            value.length <= MAX_CHOICES &&
            value.every((item) => typeof item === 'string' && item.length <= 500)
          );
        },
      },
    });
}

/** A flat map of short text values, as the portal sends for `metadata`. */
function IsTextMap(options?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) =>
    registerDecorator({
      name: 'isTextMap',
      target: target.constructor,
      propertyName: propertyName as string,
      options: { message: 'Metadata must be a set of short text values.', ...options },
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
          const entries = Object.entries(value);
          return (
            entries.length <= 30 &&
            entries.every(
              ([key, item]) => key.length <= 60 && typeof item === 'string' && item.length <= 500,
            )
          );
        },
      },
    });
}

export class ListApplicationsQueryDto extends SortedPageQuery([
  'name',
  'track',
  'status',
  'submittedAt',
]) {
  @ApiPropertyOptional({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  @IsOptional()
  @IsEnum(ApplicationStatus)
  status?: ApplicationStatus;

  @ApiPropertyOptional({ description: 'Email or name (two characters or more)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(2, 200)
  search?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() applicationFormId?: string;
}

/** The list's filters without the paging: an export takes every matching application. */
export class ExportApplicationsQueryDto extends OmitType(ListApplicationsQueryDto, [
  'page',
  'limit',
  'skip',
  'sort',
  'order',
] as const) {}

export class ExportedApplicationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  status!: ApplicationStatus;
  @ApiProperty({ type: String, nullable: true, description: 'The cohort’s name' })
  cohort!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The track’s name' })
  track!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The application form’s name' })
  applicationForm!: string | null;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt!: string | null;
}

export class ApplicationExportDto {
  @ApiProperty({ type: [ExportedApplicationDto] }) applications!: ExportedApplicationDto[];
  @ApiProperty({ description: 'How many applications match, whatever the limit' }) total!: number;
  @ApiProperty({ description: 'The most rows one export returns' }) limit!: number;
  @ApiProperty({ description: 'True when more applications match than were returned' })
  truncated!: boolean;
}

export class ResponseItemDto {
  @ApiProperty() @IsString() @Length(1, 100) fieldId!: string;
  @ApiProperty() @IsString() @Length(1, 40) fieldType!: string;

  @ApiProperty()
  @PlainText()
  @IsString()
  @MaxLength(500)
  fieldLabel!: string;

  @ApiProperty({ oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? stripHtml(value)
      : Array.isArray(value)
        ? value.map((item: unknown) => (typeof item === 'string' ? stripHtml(item) : item))
        : value,
  )
  @IsAnswer()
  answer!: string | string[];
}

export class CreateApplicationDto {
  @ApiPropertyOptional({
    description:
      'The one-time token from the emailed application link. Needed unless an admin is signed in.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  nonceToken?: string;

  @ApiPropertyOptional({
    description: 'Used when an admin applies for someone. With a link, the link decides the email.',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  applicantEmail?: string;

  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(255) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(255) lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(6, 20)
  phone?: string;

  @ApiProperty({ format: 'uuid' }) @IsUUID() cohortId!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() applicationFormId!: string;

  @ApiPropertyOptional({ type: Object, description: 'Extra short text values' })
  @IsOptional()
  @IsTextMap()
  metadata?: Record<string, string>;

  @ApiProperty({ type: [ResponseItemDto] })
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ResponseItemDto)
  responses!: ResponseItemDto[];
}

export class UpdateApplicationDto {
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(255) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(255) lastName?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @PlainText()
  @IsString()
  @Length(6, 20)
  phone?: string | null;

  @ApiPropertyOptional({ type: Object, description: 'Merged into what is stored' })
  @IsOptional()
  @IsTextMap()
  metadata?: Record<string, string>;

  @ApiPropertyOptional({ type: [ResponseItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ResponseItemDto)
  responses?: ResponseItemDto[];
}

export class UpdateApplicationStatusDto {
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  @IsEnum(ApplicationStatus)
  status!: ApplicationStatus;
}

export class BulkUpdateApplicationStatusDto extends UpdateApplicationStatusDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  applicationIds!: string[];
}

export class ApplicationNoteDto {
  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(3, 1000, { message: 'A note needs 3 to 1,000 characters.' })
  note!: string;
}

export class UploadFileDto {
  @ApiProperty({ example: 'transcript.pdf' })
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
  // Room for a `data:…;base64,` prefix.
  @MaxLength(MAX_BASE64_LENGTH + 200, { message: `The file is larger than ${MAX_FILE_LABEL}.` })
  base64Data!: string;

  @ApiPropertyOptional({ type: Object, description: '`type` names the kind of document' })
  @IsOptional()
  @IsTextMap()
  metadata?: Record<string, string>;
}

/** How someone without an account shows an application is theirs. */
export class ApplicantProofDto {
  @ApiPropertyOptional({
    description:
      'The email the application was made with. May be sent as the X-Applicant-Email header instead.',
  })
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  applicantEmail?: string;
}

export class FormFileUploadDto extends UploadFileDto {
  @ApiPropertyOptional({ description: 'The token from the emailed application link' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  nonceToken?: string;
}

export class ApplicantUploadDto extends UploadFileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  applicantEmail?: string;
}

export class AcceptAdmissionDto extends ApplicantProofDto {
  @ApiPropertyOptional({ description: 'When the applicant ticked the terms' })
  @IsOptional()
  @IsISO8601()
  termsAcceptedAt?: string;
}

export class EmergencyContactDto {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) name!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) relationship!: string;
  @ApiProperty() @Trim() @IsString() @Length(6, 20) phone!: string;
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 500) address!: string;
}

export class SubmitOnboardingDto extends ApplicantProofDto {
  @ApiProperty({ type: [EmergencyContactDto], description: 'Two or three people' })
  @IsArray()
  @ArrayMinSize(2, { message: 'Add at least two emergency contacts.' })
  @ArrayMaxSize(3, { message: 'Add at most three emergency contacts.' })
  @ValidateNested({ each: true })
  @Type(() => EmergencyContactDto)
  emergencyContacts!: EmergencyContactDto[];
}

export const REVIEW_DECISIONS = ['approved', 'rejected'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export class ReviewDocumentDto {
  @ApiProperty({ enum: REVIEW_DECISIONS })
  @IsIn(REVIEW_DECISIONS)
  status!: ReviewDecision;

  @ApiPropertyOptional({ description: 'Needed when rejecting' })
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string;
}

export class BulkReviewDocumentsDto extends ReviewDocumentDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  documentIds!: string[];
}

export class BulkStatusResultDto {
  @ApiProperty() updatedCount!: number;
  @ApiProperty({ type: [Object], description: 'Applications left as they were, and why' })
  skipped!: { id: string; reason: string }[];
}

export class UploadedFileDto {
  @ApiProperty({ description: 'Store this as the answer to the file field' })
  key!: string;
}

/** Shape notes for the docs; the service builds the value. */
export class ApplicationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' }) status!: string;
  @ApiProperty() submittedAt!: string;
  @ApiPropertyOptional() applicantEmail?: string;
  @ApiPropertyOptional() firstName?: string;
  @ApiPropertyOptional() lastName?: string;
  @ApiPropertyOptional({ nullable: true }) phone?: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) metadata?: object | null;
  @ApiPropertyOptional({ type: [Object], nullable: true }) responses?: unknown;
  @ApiPropertyOptional({ nullable: true }) reviewedAt?: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) reviewer?: object | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) cohort?: object | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) track?: object | null;
  @ApiPropertyOptional({ type: Object, nullable: true }) applicationForm?: object | null;
  @ApiPropertyOptional({ type: [Object] }) notes?: object[];
  @ApiPropertyOptional({ type: [Object] }) documents?: object[];
  @ApiPropertyOptional({
    type: Object,
    description:
      'The applicant’s latest entry test attempt: `state` is not_started, in_progress, submitted or expired, with `startedAt`, `submittedAt` and the `distributionId` it was made on. On one application, for its owner and admins.',
  })
  entryTest?: object;
}
