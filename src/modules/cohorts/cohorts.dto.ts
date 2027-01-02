import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../common/dto/pagination.dto';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { PlainText } from '../../common/transformers';
import { CohortStatus, StudentStatus } from '../../generated/prisma/enums';

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;
const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

export class ListCohortsQueryDto extends SortedPageQuery([
  'name',
  'startDate',
  'endDate',
  'status',
  'students',
  'tracks',
]) {
  @ApiPropertyOptional({ enum: CohortStatus, enumName: 'CohortStatus' })
  @IsOptional()
  @IsEnum(CohortStatus)
  status?: CohortStatus;

  @ApiPropertyOptional({ description: 'Only cohorts that are (or are not) taking applications' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  accepting?: boolean;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only cohorts that offer this track' })
  @IsOptional()
  @IsUUID()
  trackId?: string;

  @ApiPropertyOptional({ description: 'Matches the name or description' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class ListCohortStudentsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: 'One status, or several separated by commas',
    example: 'ONBOARDING,ONBOARDING_SUBMITTED',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value !== '' ? value.split(',') : undefined,
  )
  @IsEnum(StudentStatus, { each: true })
  status?: StudentStatus[];

  @ApiPropertyOptional({ description: 'Student number, email or name (two characters or more)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @PlainText()
  @IsString()
  @Length(2, 200)
  search?: string;
}

export class CreateCohortDto {
  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a cohort name.' })
  name!: string;

  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 4000, { message: 'Describe the cohort.' })
  description!: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'Tracks offered' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  tracks?: string[];

  @ApiProperty({ format: 'date-time' })
  @Type(() => Date)
  @IsDate({ message: 'Enter a start date.' })
  startDate!: Date;

  @ApiProperty({ format: 'date-time' })
  @Type(() => Date)
  @IsDate({ message: 'Enter an end date.' })
  endDate!: Date;

  @ApiProperty({ minimum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(10, { message: 'A cohort needs room for at least 10 students.' })
  @Max(100_000)
  maxStudents!: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    default: 10,
    description:
      'Track knowledge questions in the entry tests written when it becomes active or opens for applications',
  })
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Ask for at least one track knowledge question.' })
  @Max(50, { message: 'Ask for 50 track knowledge questions or fewer.' })
  entryKnowledgeQuestions?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    default: 10,
    description: 'Aptitude and logic questions in those entry tests',
  })
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Ask for at least one aptitude question.' })
  @Max(50, { message: 'Ask for 50 aptitude questions or fewer.' })
  entryAptitudeQuestions?: number;

  @ApiPropertyOptional({ enum: CohortStatus, enumName: 'CohortStatus', default: 'DRAFT' })
  @IsOptional()
  @IsEnum(CohortStatus)
  status?: CohortStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  applicationFormId?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  applicationStartAt?: Date;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  applicationEndAt?: Date;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'When the entry tests open. Required to open applications',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  entryTestStartAt?: Date;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'When the entry tests close: after applications do',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  entryTestEndAt?: Date;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  acceptingApplications?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Only read when this request makes the cohort active while another one is. true completes that cohort and stops its applications; without it the request is refused with ACTIVE_COHORT_EXISTS. Before the end date of that cohort only a super admin may send true.',
  })
  @IsOptional()
  @IsBoolean()
  completeActiveCohort?: boolean;
}

export class UpdateCohortDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a cohort name.' })
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 4000, { message: 'Describe the cohort.' })
  description?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'The full list of tracks offered; tracks left out are removed',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  tracks?: string[];

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startDate?: Date;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endDate?: Date;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  maxStudents?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description:
      'Track knowledge questions in the entry tests written when it becomes active or opens for applications',
  })
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Ask for at least one track knowledge question.' })
  @Max(50, { message: 'Ask for 50 track knowledge questions or fewer.' })
  entryKnowledgeQuestions?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description: 'Aptitude and logic questions in those entry tests',
  })
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Ask for at least one aptitude question.' })
  @Max(50, { message: 'Ask for 50 aptitude questions or fewer.' })
  entryAptitudeQuestions?: number;

  @ApiPropertyOptional({ enum: CohortStatus, enumName: 'CohortStatus' })
  @IsOptional()
  @IsEnum(CohortStatus)
  status?: CohortStatus;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'null detaches the form',
  })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsUUID()
  applicationFormId?: string | null;

  @ApiPropertyOptional({ type: Date, format: 'date-time', nullable: true })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  applicationStartAt?: Date | null;

  @ApiPropertyOptional({ type: Date, format: 'date-time', nullable: true })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  applicationEndAt?: Date | null;

  @ApiPropertyOptional({
    type: Date,
    format: 'date-time',
    nullable: true,
    description: 'When the entry tests open. Required to open applications',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  entryTestStartAt?: Date | null;

  @ApiPropertyOptional({
    type: Date,
    format: 'date-time',
    nullable: true,
    description: 'When the entry tests close: after applications do',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  entryTestEndAt?: Date | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  acceptingApplications?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Only read when this request makes the cohort active while another one is. true completes that cohort and stops its applications; without it the request is refused with ACTIVE_COHORT_EXISTS. Before the end date of that cohort only a super admin may send true.',
  })
  @IsOptional()
  @IsBoolean()
  completeActiveCohort?: boolean;
}

class TutorUserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, nullable: true }) firstName!: string | null;
  @ApiProperty({ type: String, nullable: true }) lastName!: string | null;
}

class TutorRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: TutorUserDto }) user!: TutorUserDto;
}

export class CohortTrackTutorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) role!: string | null;
  @ApiProperty({ type: TutorRefDto }) tutor!: TutorRefDto;
}

export class CohortTutorDto extends CohortTrackTutorDto {
  @ApiProperty({ format: 'uuid' }) trackId!: string;
  @ApiProperty() trackName!: string;
}

export class CohortTrackDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ type: [CohortTrackTutorDto], description: 'Staff of the cohort only' })
  tutors?: CohortTrackTutorDto[];
}

export class CohortFormDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
}

export class CohortDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ type: [CohortTrackDto] }) tracks!: CohortTrackDto[];
  @ApiPropertyOptional({ type: [CohortTutorDto], description: 'Staff of the cohort only' })
  tutors?: CohortTutorDto[];
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Staff of the cohort only' })
  instructorName?: string | null;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ format: 'date-time' }) endDate!: string;
  @ApiPropertyOptional({ description: 'Staff of the cohort only' }) maxStudents?: number;
  @ApiPropertyOptional({ description: 'Staff of the cohort only' })
  entryKnowledgeQuestions?: number;
  @ApiPropertyOptional({ description: 'Staff of the cohort only' }) entryAptitudeQuestions?: number;
  @ApiProperty({ enum: CohortStatus, enumName: 'CohortStatus' }) status!: CohortStatus;
  @ApiProperty() acceptingApplications!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  applicationStartAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  applicationEndAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  entryTestStartAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  entryTestEndAt!: string | null;
  @ApiPropertyOptional({ description: 'Enrolled students. Staff of the cohort only' })
  students?: number;
  @ApiPropertyOptional({ description: 'Applications received. Staff of the cohort only' })
  applicantCount?: number;
  @ApiProperty({ type: CohortFormDto, nullable: true }) applicationForm!: CohortFormDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CloseExpiredDto {
  @ApiProperty() closedCount!: number;
}

export class TaughtItemDto {
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) taughtAt!: string | null;
}

export class TrackProgressDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [TaughtItemDto] }) items!: TaughtItemDto[];
}

export class MarkTaughtDto {
  @ApiProperty({ description: 'The item’s title, exactly as in the syllabus' })
  @IsString()
  @Length(1, 1000)
  title!: string;

  @ApiProperty() @IsBoolean() taught!: boolean;
}
