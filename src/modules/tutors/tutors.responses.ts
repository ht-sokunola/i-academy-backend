import { ApiProperty } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { PersonDto } from '../users/dto/person.dto';
import { TrackStatus, TutorDocumentCategory, TutorStatus } from '../../generated/prisma/enums';

export class TutorAvailabilityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: '0 is Sunday' }) dayOfWeek!: number;
  @ApiProperty({ description: 'HH:MM' }) startTime!: string;
  @ApiProperty({ description: 'HH:MM' }) endTime!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
}

export class TutorDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileKey!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ type: String, nullable: true }) fileType!: string | null;
  @ApiProperty({ enum: TutorDocumentCategory, enumName: 'TutorDocumentCategory', nullable: true })
  category!: TutorDocumentCategory | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({ description: 'A link that works for a short time' }) url!: string;
}

export class TutorTrackDto extends NamedRefDto {
  @ApiProperty({ enum: TrackStatus, enumName: 'TrackStatus' }) status!: TrackStatus;
}

export class TutorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: TutorStatus, enumName: 'TutorStatus' }) status!: TutorStatus;
  @ApiProperty({ type: String, nullable: true }) bio!: string | null;
  @ApiProperty({ type: String, nullable: true }) headline!: string | null;
  @ApiProperty({ type: String, nullable: true }) timezone!: string | null;
  @ApiProperty({ type: Number, nullable: true }) yearsExperience!: number | null;
  @ApiProperty({ type: [String] }) specialties!: string[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: PersonDto }) user!: PersonDto;
  @ApiProperty({ type: [TutorAvailabilityDto] }) availability!: TutorAvailabilityDto[];
  @ApiProperty({ type: [TutorDocumentDto] }) documents!: TutorDocumentDto[];
  @ApiProperty({ type: [TutorTrackDto] }) tracks!: TutorTrackDto[];
}
