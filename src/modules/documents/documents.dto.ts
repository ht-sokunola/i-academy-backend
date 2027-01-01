import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PlainText } from '../../common/transformers';
import { DocumentVerificationStatus } from '../../generated/prisma/enums';
import { LimitListQueryDto } from '../assessments/assessments.dto';
import { OUTCOMES, type Outcome } from './documents.constants';

/**
 * `/verification` was an outside service that used snake_case and its own list shape. These
 * routes keep both, so `lib/api/document.ts` in the portal carries over as it is.
 */
export class ListVerificationsQueryDto extends LimitListQueryDto {
  @ApiPropertyOptional({ enum: DocumentVerificationStatus, description: 'Progress of the check.' })
  @IsOptional()
  @IsEnum(DocumentVerificationStatus)
  status?: DocumentVerificationStatus;

  @ApiPropertyOptional({ enum: OUTCOMES, description: 'The outcome that stands.' })
  @IsOptional()
  @IsIn(OUTCOMES)
  verification_status?: Outcome;
}

export class SubmitVerificationDto {
  @ApiProperty({ format: 'uuid', description: 'The id of an application or student document.' })
  @IsUUID()
  file_id!: string;

  @ApiPropertyOptional({
    description:
      'What the document should be, such as `passport`. Defaults to what was asked for at upload.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @PlainText()
  document_type?: string;
}

export class DecideVerificationDto {
  @ApiProperty({ enum: OUTCOMES })
  @IsIn(OUTCOMES)
  decision!: Outcome;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @PlainText()
  note?: string;
}
