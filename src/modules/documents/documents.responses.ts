import { ApiProperty } from '@nestjs/swagger';
import { ListPageDto } from '../assessments/assessments.responses';
import { OUTCOMES } from './documents.constants';
import { DocumentVerificationStatus } from '../../generated/prisma/enums';

export class VerificationReasonDto {
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
}

export class VerificationDecisionDto {
  @ApiProperty({ enum: OUTCOMES }) status!: (typeof OUTCOMES)[number];
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decided_by!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decided_at!: string | null;
}

export class DocumentOwnerDto {
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) application_id!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) student_id!: string | null;
}

export class VerificationDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) file_id!: string | null;
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty({ enum: ['application', 'student'], nullable: true }) source!:
    'application' | 'student' | null;
  @ApiProperty({ type: String, nullable: true }) filename!: string | null;
  @ApiProperty({ type: String, nullable: true }) file_type!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'What it was expected to be' })
  document_type!: string | null;
  @ApiProperty({ type: String, nullable: true }) detected_type!: string | null;
  @ApiProperty({ enum: DocumentVerificationStatus, enumName: 'DocumentVerificationStatus' })
  status!: DocumentVerificationStatus;
  @ApiProperty({
    enum: OUTCOMES,
    nullable: true,
    description: 'The outcome that stands: the admin’s decision when there is one',
  })
  verification_status!: (typeof OUTCOMES)[number] | null;
  @ApiProperty({ enum: OUTCOMES, nullable: true }) automatic_status!:
    (typeof OUTCOMES)[number] | null;
  @ApiProperty({ type: [VerificationReasonDto] }) reasons!: VerificationReasonDto[];
  @ApiProperty({ type: Number, nullable: true }) confidence!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) signature_detected!: boolean | null;
  @ApiProperty({ type: VerificationDecisionDto, nullable: true })
  decision!: VerificationDecisionDto | null;
  @ApiProperty({ type: String, nullable: true }) reader!: string | null;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
  @ApiProperty({ type: DocumentOwnerDto, nullable: true }) owner!: DocumentOwnerDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) uploaded_at!: string | null;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
  @ApiProperty({ format: 'date-time' }) queued_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) processed_at!: string | null;
}

export class VerificationResultDto extends VerificationDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string', nullable: true },
    nullable: true,
    description: 'The fields read from the document',
  })
  extracted_data!: Record<string, string | null> | null;
  @ApiProperty({ description: 'A link that works for a short time' }) blob_url!: string;
}

export class VerificationListDto extends ListPageDto {
  @ApiProperty({ type: [VerificationDto] }) documents!: VerificationDto[];
}

export class VerificationQueuedDto {
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty({ format: 'uuid' }) file_id!: string;
  @ApiProperty({ enum: DocumentVerificationStatus, enumName: 'DocumentVerificationStatus' })
  status!: DocumentVerificationStatus;
  @ApiProperty() message!: string;
}

export class VerificationStatusDto {
  @ApiProperty({ format: 'uuid' }) file_id!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) task_id!: string | null;
  @ApiProperty({ enum: ['NOT_STARTED', 'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'] }) status!:
    'NOT_STARTED' | 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  @ApiProperty({ enum: OUTCOMES, nullable: true }) verification_status!:
    (typeof OUTCOMES)[number] | null;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updated_at!: string | null;
}

export class VerificationTaskResultDto {
  @ApiProperty({ format: 'uuid' }) file_id!: string;
  @ApiProperty({ enum: OUTCOMES, nullable: true }) verification_status!:
    (typeof OUTCOMES)[number] | null;
  @ApiProperty({ enum: OUTCOMES, nullable: true }) automatic_status!:
    (typeof OUTCOMES)[number] | null;
}

export class VerificationTaskDto {
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty({ format: 'uuid' }) file_id!: string;
  @ApiProperty({ enum: DocumentVerificationStatus, enumName: 'DocumentVerificationStatus' })
  status!: DocumentVerificationStatus;
  @ApiProperty({
    type: VerificationTaskResultDto,
    nullable: true,
    description: 'Once the check has finished',
  })
  result!: VerificationTaskResultDto | null;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
  @ApiProperty({ type: String, enum: [null], nullable: true }) error_details!: null;
}
