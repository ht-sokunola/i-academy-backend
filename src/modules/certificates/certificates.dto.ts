import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { PlainText } from '../../common/transformers';
import { CertificateStatus } from '../../generated/prisma/enums';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

export const DEFAULT_CERTIFICATE_TITLE = 'Certificate of Completion';

/** Why a student in the cohort and track does not get a certificate from a bulk issue. */
export const SKIP_REASONS = ['NOT_GRADUATED', 'ALREADY_CERTIFIED', 'NO_NAME'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export class ListCertificatesQueryDto extends SortedPageQuery([
  'recipientName',
  'trackName',
  'cohortName',
  'serial',
  'issuedAt',
  'status',
]) {
  @ApiPropertyOptional({ enum: CertificateStatus, enumName: 'CertificateStatus' })
  @IsOptional()
  @IsEnum(CertificateStatus)
  status?: CertificateStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() studentId?: string;

  @ApiPropertyOptional({
    description: 'Recipient name, certificate number or student number (two characters or more)',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(2, 200)
  search?: string;
}

export class CohortTrackQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() cohortId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() trackId!: string;
}

class CertificateTitleDto {
  @ApiPropertyOptional({ default: DEFAULT_CERTIFICATE_TITLE, maxLength: 120 })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(3, 120)
  title?: string;
}

export class IssueCertificateDto extends CertificateTitleDto {
  @ApiProperty({ format: 'uuid', description: 'The student (their student id)' })
  @IsUUID()
  studentId!: string;
}

export class BulkIssueCertificatesDto extends CertificateTitleDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() cohortId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() trackId!: string;
}

export class RevokeCertificateDto {
  @ApiProperty({ minLength: 5, maxLength: 500, description: 'Why it is being revoked' })
  @PlainText()
  @IsString()
  @Length(5, 500)
  reason!: string;
}

export class CertificateDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'The verification code, 12 characters' }) code!: string;
  @ApiProperty({ example: 'HTA-CERT-2026-000123' }) serial!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: CertificateStatus, enumName: 'CertificateStatus' })
  status!: CertificateStatus;
  @ApiProperty({ description: 'The name as printed, fixed when it was issued' })
  recipientName!: string;
  @ApiProperty() trackName!: string;
  @ApiProperty() cohortName!: string;
  @ApiProperty({ format: 'uuid' }) studentId!: string;
  @ApiProperty() studentNumber!: string;
  @ApiProperty({ format: 'uuid' }) cohortId!: string;
  @ApiProperty({ format: 'uuid' }) trackId!: string;
  @ApiProperty() issuedAt!: string;
  @ApiProperty({ nullable: true, type: String }) revokedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) revokedReason!: string | null;
  @ApiProperty({ description: 'The public page that confirms this certificate' })
  verifyUrl!: string;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Staff only' })
  issuedByName?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Staff only' })
  revokedByName?: string | null;
}

export class CertificateCandidateDto {
  @ApiProperty({ format: 'uuid' }) studentId!: string;
  @ApiProperty() studentNumber!: string;
  @ApiProperty({ description: 'The name that would be printed' }) name!: string;
}

export class SkippedCandidateDto extends CertificateCandidateDto {
  @ApiProperty({ enum: SKIP_REASONS }) reason!: SkipReason;
  @ApiProperty({ description: 'The reason in words' }) message!: string;
}

export class CertificateCandidatesDto {
  @ApiProperty({ type: [CertificateCandidateDto] }) eligible!: CertificateCandidateDto[];
  @ApiProperty({ type: [SkippedCandidateDto] }) skipped!: SkippedCandidateDto[];
}

export class BulkIssueResultDto {
  @ApiProperty({ type: [CertificateDto] }) issued!: CertificateDto[];
  @ApiProperty({ type: [SkippedCandidateDto] }) skipped!: SkippedCandidateDto[];
}

/** All a verifier is told: enough to match the paper in front of them, and no way to reach the person. */
export class VerifiedCertificateDto {
  @ApiProperty({ enum: CertificateStatus, enumName: 'CertificateStatus' })
  status!: CertificateStatus;
  @ApiProperty() serial!: string;
  @ApiProperty() title!: string;
  @ApiProperty() recipientName!: string;
  @ApiProperty() trackName!: string;
  @ApiProperty() cohortName!: string;
  @ApiProperty() issuedAt!: string;
  @ApiProperty({ nullable: true, type: String }) revokedAt!: string | null;
}

export class CertificateStatsDto implements Record<CertificateStatus, number> {
  @ApiProperty() ISSUED!: number;
  @ApiProperty() REVOKED!: number;
}

export class CertificateListExtrasDto {
  @ApiProperty({ type: CertificateStatsDto }) stats!: CertificateStatsDto;
}
