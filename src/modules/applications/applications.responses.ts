import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { ResponseItemDto, REVIEW_STATUSES } from './applications.dto';
import { ApplicationStatus, CohortStatus, TrackStatus } from '../../generated/prisma/enums';

export class ApplicationCohortDto extends NamedRefDto {
  @ApiProperty({ enum: CohortStatus, enumName: 'CohortStatus' }) status!: CohortStatus;
  @ApiProperty() acceptingApplications!: boolean;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ format: 'date-time' }) endDate!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) applicationStartAt!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) applicationEndAt!:
    string | null;
}

export class ApplicationTrackDto extends NamedRefDto {
  @ApiProperty({ enum: TrackStatus, enumName: 'TrackStatus' }) status!: TrackStatus;
}

export class ApplicationReviewerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
}

export class ApplicationFormRefDto extends NamedRefDto {
  @ApiProperty() isActive!: boolean;
}

export class ApplicationNoteEntryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) authorId!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class DocumentReadingDto {
  @ApiProperty({ description: 'pending, completed, failed or skipped' }) status!: string;
  @ApiProperty({ type: String, nullable: true, description: 'For admins, on one application' })
  extractedText!: string | null;
  @ApiProperty({ type: String, nullable: true }) extractionMethod!: string | null;
  @ApiProperty({ type: String, nullable: true }) classifiedType!: string | null;
  @ApiProperty({ type: Number, nullable: true }) classificationConfidence!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) signatureDetected!: boolean | null;
  @ApiProperty({ type: Number, nullable: true }) signatureConfidence!: number | null;
  @ApiProperty() typeMismatch!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) processedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
}

export class ApplicationDocumentReviewDto {
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: (typeof REVIEW_STATUSES)[number];
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'For admins' })
  reviewedBy!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null;
}

export class ApplicationDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileKey!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ type: String, nullable: true }) fileType!: string | null;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({ description: 'A link that works for a short time' }) url!: string;
  @ApiProperty({
    type: DocumentReadingDto,
    nullable: true,
    description: 'What the automatic check read; null when never put forward',
  })
  ocr!: DocumentReadingDto | null;
  @ApiProperty({
    type: ApplicationDocumentReviewDto,
    nullable: true,
    description: 'Null for a file that is not reviewed',
  })
  review!: ApplicationDocumentReviewDto | null;
}

/** The applicant's latest attempt at the entry test. */
export class EntryTestProgressDto {
  @ApiProperty({ enum: ['not_started', 'in_progress', 'submitted', 'expired'] }) state!:
    'not_started' | 'in_progress' | 'submitted' | 'expired';
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) startedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt!: string | null;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'The distribution it was made on: a test given since then is a new one',
  })
  distributionId!: string | null;
}

/** Someone who holds only the id gets the first five fields. */
export class ApplicationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  status!: ApplicationStatus;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
  @ApiProperty({ type: ApplicationCohortDto, nullable: true }) cohort!: ApplicationCohortDto | null;
  @ApiProperty({ type: ApplicationTrackDto, nullable: true }) track!: ApplicationTrackDto | null;
  @ApiPropertyOptional() applicantEmail?: string;
  @ApiPropertyOptional() firstName?: string;
  @ApiPropertyOptional() lastName?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) phone?: string | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  metadata?: Record<string, unknown> | null;
  @ApiPropertyOptional({
    type: [ResponseItemDto],
    nullable: true,
    description: 'A file answer is a link that works for a short time',
  })
  responses?: ResponseItemDto[] | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) reviewedAt?:
    string | null;
  @ApiPropertyOptional({ type: ApplicationReviewerDto, nullable: true, description: 'For admins' })
  reviewer?: ApplicationReviewerDto | null;
  @ApiPropertyOptional({ type: ApplicationFormRefDto, nullable: true })
  applicationForm?: ApplicationFormRefDto | null;
  @ApiPropertyOptional({ type: [ApplicationNoteEntryDto], description: 'Empty for the applicant' })
  notes?: ApplicationNoteEntryDto[];
  @ApiPropertyOptional({ type: [ApplicationDocumentDto] }) documents?: ApplicationDocumentDto[];
  @ApiPropertyOptional({
    type: EntryTestProgressDto,
    description: 'On one application, not on the list',
  })
  entryTest?: EntryTestProgressDto;
}

export class ApplicationListExtrasDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    description: 'Applications at each status that has any, by ApplicationStatus',
  })
  stats!: Record<string, number>;
}
