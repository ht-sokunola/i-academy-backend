import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { PlainText } from '../../common/transformers';
import { TrackStatus } from '../../generated/prisma/enums';

export class ListTracksQueryDto extends SortedPageQuery([
  'name',
  'createdAt',
  'status',
  'tutors',
  'cohorts',
]) {
  @ApiPropertyOptional({ enum: TrackStatus, enumName: 'TrackStatus' })
  @IsOptional()
  @IsEnum(TrackStatus)
  status?: TrackStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only tracks offered in this cohort' })
  @IsOptional()
  @IsUUID()
  cohortId?: string;

  @ApiPropertyOptional({ description: 'Matches the name or description' })
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class SyllabusItemDto {
  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Give each syllabus item a title.' })
  title!: string;

  @ApiProperty()
  @PlainText()
  @IsString()
  @MaxLength(4000)
  description!: string;
}

export class CreateTrackDto {
  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a track name.' })
  name!: string;

  @ApiProperty()
  @PlainText()
  @IsString()
  @MaxLength(4000)
  description!: string;

  @ApiProperty({ type: [SyllabusItemDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one syllabus item.' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SyllabusItemDto)
  syllabus!: SyllabusItemDto[];

  @ApiPropertyOptional({ enum: TrackStatus, enumName: 'TrackStatus', default: TrackStatus.DRAFT })
  @IsOptional()
  @IsEnum(TrackStatus)
  status?: TrackStatus;
}

export class UpdateTrackDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a track name.' })
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ type: [SyllabusItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one syllabus item.' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SyllabusItemDto)
  syllabus?: SyllabusItemDto[];

  @ApiPropertyOptional({ enum: TrackStatus, enumName: 'TrackStatus' })
  @IsOptional()
  @IsEnum(TrackStatus)
  status?: TrackStatus;
}

export class TrackTutorInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tutorId!: string;

  @ApiPropertyOptional({ example: 'Lead tutor' })
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 255)
  role?: string;
}

export class AddTutorsDto {
  @ApiProperty({ type: [TrackTutorInputDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one tutor.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => TrackTutorInputDto)
  tutors!: TrackTutorInputDto[];
}

export class ReplaceTutorsDto {
  @ApiProperty({ type: [TrackTutorInputDto], description: 'Everyone who teaches it; may be empty' })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique((item: TrackTutorInputDto) => item?.tutorId, {
    message: 'Choose each tutor only once.',
  })
  @ValidateNested({ each: true })
  @Type(() => TrackTutorInputDto)
  tutors!: TrackTutorInputDto[];
}

export class TrackCohortDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() status!: string;
}

export class TrackTutorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) role!: string | null;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
}

export class TrackLocksDto {
  @ApiProperty() name!: boolean;
  @ApiProperty() status!: boolean;
  @ApiProperty({ type: [Boolean], description: 'One per syllabus item, in order' })
  syllabus!: boolean[];
}

export class TrackDto {
  @ApiPropertyOptional({
    type: TrackLocksDto,
    description: 'What a running cohort depends on, so it cannot be changed. One track, signed in',
  })
  locks?: TrackLocksDto;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ type: [SyllabusItemDto] }) syllabus!: SyllabusItemDto[];
  @ApiProperty({ enum: TrackStatus, enumName: 'TrackStatus' }) status!: TrackStatus;
  @ApiProperty() cohortCount!: number;
  @ApiProperty({ type: [TrackCohortDto] }) cohorts!: TrackCohortDto[];
  @ApiPropertyOptional({ type: [TrackTutorDto], description: 'Signed-in callers only' })
  tutors?: TrackTutorDto[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
