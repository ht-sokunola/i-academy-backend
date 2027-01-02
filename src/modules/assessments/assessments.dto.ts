import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { NormalizeEmail, PlainText } from '../../common/transformers';
import { SortedPageQuery, type SortOrder } from '../../common/dto/sorting.dto';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentTargetType,
} from '../../generated/prisma/enums';
import { DIFFICULTIES, QUESTION_TYPE_CHOICES } from './generator/question-generator';

/**
 * The assessment screens were written against an outside service that used snake_case and its
 * own list shape. These endpoints keep both, so the screens' hooks and types carry over as
 * they are; only the usual `{ success, data }` envelope is added around them.
 */

/** The screens send "" for a select nobody touched; treat it as not sent. */
const EmptyToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    value === '' || value === null ? undefined : value,
  );

const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export class ListQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  /** `page_size` as it was sent. Private, so validation's whitelist does not see a stray field. */
  #pageSize?: number;

  /**
   * How many rows a page holds. Every other list in the service calls this `limit`; a list
   * that also accepts that name (`LimitListQueryDto`, the notification lists) declares it,
   * and whichever arrived is read here. That keeps everything after the controller on one
   * name and the answer in its `page_size` shape.
   */
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  get page_size(): number {
    return this.#pageSize ?? (this as { limit?: number }).limit ?? 20;
  }

  set page_size(value: number) {
    this.#pageSize = value;
  }

  get skip(): number {
    return (this.page - 1) * this.page_size;
  }
}

/**
 * A `page_size` list that also takes `limit`, so no list in the API refuses the name the
 * others use. Every list in this module is built on it.
 */
export class LimitListQueryDto extends ListQueryDto {
  /** Another name for `page_size`. `page_size` wins when both are sent. */
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    description: 'Another name for page_size, as the other lists call it.',
  })
  @IsOptional()
  @Transform(({ value, obj }: { value: unknown; obj: Record<string, unknown> }) =>
    obj.page_size !== undefined || value === undefined || value === '' ? undefined : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** `{ <key>: items, total, page, page_size, total_pages, has_next, has_previous }`. */
export function listOf<K extends string, T, E extends object = object>(
  key: K,
  items: T[],
  total: number,
  query: ListQueryDto,
  extra?: E,
) {
  const totalPages = Math.ceil(total / query.page_size);
  return {
    [key]: items,
    total,
    page: query.page,
    page_size: query.page_size,
    total_pages: totalPages,
    has_next: query.page < totalPages,
    has_previous: query.page > 1,
    ...extra,
  } as Record<K, T[]> & {
    total: number;
    page: number;
    page_size: number;
    total_pages: number;
    has_next: boolean;
    has_previous: boolean;
  } & E;
}

const ASSESSMENT_SORTS = [
  'course_type',
  'difficulty',
  'estimated_duration',
  'question_type',
  'num_questions',
  'created_at',
] as const;

export class ListAssessmentsQueryDto extends LimitListQueryDto {
  @ApiPropertyOptional({ enum: ASSESSMENT_SORTS, description: 'Newest first when left out' })
  @IsOptional()
  @IsIn(ASSESSMENT_SORTS)
  sort?: (typeof ASSESSMENT_SORTS)[number];

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: SortOrder = 'asc';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) course_type?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) difficulty?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) question_type?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) candidate_level?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) search?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  created_after?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  created_before?: string;
}

export class GenerateAssessmentDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  cohort_id?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  track_id?: string;

  @ApiProperty({ example: 'cybersecurity', description: 'A course identifier or a track name' })
  @PlainText()
  @IsString()
  @Length(1, 120, { message: 'Choose a course.' })
  course_type!: string;

  @ApiProperty({ enum: DIFFICULTIES })
  @IsIn(DIFFICULTIES, { message: 'Choose a difficulty.' })
  difficulty!: string;

  @ApiProperty({ enum: QUESTION_TYPE_CHOICES })
  @IsIn(QUESTION_TYPE_CHOICES, { message: 'Choose a question type.' })
  question_type!: string;

  /** A test for enrolled students. An entry test is sized by its two sections instead. */
  @ApiPropertyOptional({ minimum: 1, maximum: 100, description: 'Required unless an entry test' })
  @ValidateIf((dto: GenerateAssessmentDto) => dto.variant !== 'application')
  @Type(() => Number)
  @IsInt({ message: 'Enter how many questions to write.' })
  @Min(1, { message: 'Ask for at least one question.' })
  @Max(100, { message: 'Ask for 100 questions or fewer.' })
  num_questions?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description: "Entry test only, required there: general knowledge of the track's field",
  })
  @ValidateIf((dto: GenerateAssessmentDto) => dto.variant === 'application')
  @Type(() => Number)
  @IsInt({ message: 'Enter how many track knowledge questions to write.' })
  @Min(1, { message: 'Ask for at least one track knowledge question.' })
  @Max(50, { message: 'Ask for 50 track knowledge questions or fewer.' })
  knowledge_questions?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description: 'Entry test only, required there: aptitude and logic',
  })
  @ValidateIf((dto: GenerateAssessmentDto) => dto.variant === 'application')
  @Type(() => Number)
  @IsInt({ message: 'Enter how many aptitude questions to write.' })
  @Min(1, { message: 'Ask for at least one aptitude question.' })
  @Max(50, { message: 'Ask for 50 aptitude questions or fewer.' })
  aptitude_questions?: number;

  @ApiPropertyOptional({
    type: [String],
    description:
      "Track test only: titles from the track's syllabus to draw the questions from. All of them when left out",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one topic.' })
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  topics?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(120)
  candidate_level?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  focus_areas?: string[];

  @ApiPropertyOptional({ enum: ['application', 'track'], default: 'track' })
  @IsOptional()
  @IsIn(['application', 'track'])
  variant?: string;
}

export class ListScoresQueryDto extends LimitListQueryDto {
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sort_order?: 'asc' | 'desc';

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  min_score?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  max_score?: number;

  @ApiPropertyOptional() @IsOptional() @Transform(toBoolean) @IsBoolean() passed?: boolean;
}

export class ListDistributionsQueryDto extends LimitListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() assessmentId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Required unless you are staff' })
  @IsOptional()
  @IsUUID()
  cohortId?: string;
}

export class RecipientDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  user_id?: string;

  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(254) email!: string;

  @ApiProperty() @PlainText() @IsString() @Length(1, 255) name!: string;
}

class DistributionSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1, { message: 'Allow at least one attempt.' })
  @Max(10, { message: 'Allow ten attempts or fewer.' })
  max_attempts?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 600,
    description: "Leave out to use the assessment's own duration",
  })
  @Transform(({ value }: { value: unknown }) =>
    value === '' || value === null || value === 0 ? undefined : value,
  )
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(600, { message: 'Set a time limit of 600 minutes or less.' })
  time_limit_minutes?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 70 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100, { message: 'The pass mark is a percentage, from 0 to 100.' })
  passing_score?: number;

  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() is_proctored?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() shuffle_questions?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() shuffle_options?: boolean;
}

export class CreateDistributionDto extends DistributionSettingsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() assessment_id!: string;

  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Give the distribution a title.' })
  title!: string;

  @ApiPropertyOptional({ enum: AssessmentTargetType, default: AssessmentTargetType.GROUP })
  @IsOptional()
  @IsEnum(AssessmentTargetType)
  target_type?: AssessmentTargetType;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required for a GROUP distribution' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  cohort_id?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  track_id?: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateString({}, { message: 'Choose when the assessment opens.' })
  available_from!: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateString({}, { message: 'Choose when the assessment closes.' })
  available_until!: string;

  @ApiPropertyOptional({ type: [RecipientDto], description: 'INDIVIDUAL distributions only' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RecipientDto)
  recipients?: RecipientDto[];
}

export class UpdateDistributionDto extends DistributionSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Give the distribution a title.' })
  title?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  available_from?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  available_until?: string;
}

export class StartSessionDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  assignment_id?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  distribution_id?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Applicants (no sign-in): the application this attempt belongs to',
  })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  application_id?: string;

  @ApiPropertyOptional({ description: 'Applicants: the email the application was made with' })
  @EmptyToUndefined()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  applicant_email?: string;
}

export class SaveAnswersDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: {
      oneOf: [
        { type: 'string' },
        { type: 'boolean' },
        { type: 'array', items: { type: 'string' } },
      ],
    },
    example: { q1: 'Option text', q2: true, q3: ['First option', 'Third option'] },
  })
  @IsObject({ message: 'Send the answers as an object keyed by question.' })
  answers!: Record<string, unknown>;
}

export class SubmitSessionDto {
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: {
      oneOf: [
        { type: 'string' },
        { type: 'boolean' },
        { type: 'array', items: { type: 'string' } },
      ],
    },
  })
  @IsOptional()
  @IsObject({ message: 'Send the answers as an object keyed by question.' })
  answers?: Record<string, unknown>;
}

export class SubmitAssessmentDto extends SubmitSessionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() session_id!: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @EmptyToUndefined()
  @IsOptional()
  @IsUUID()
  assessment_id?: string;
}

export class LogEventDto {
  @ApiProperty({ example: 'TAB_SWITCH' })
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,59}$/, { message: 'That event type is not valid.' })
  event_type!: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  event_data?: Record<string, unknown>;
}

export class ListEventsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,59}$/)
  event_type?: string;
}

export class MyAssignmentsQueryDto extends LimitListQueryDto {
  @ApiPropertyOptional({ enum: AssessmentAssignmentStatus })
  @IsOptional()
  @IsEnum(AssessmentAssignmentStatus)
  status?: AssessmentAssignmentStatus;
}

export class ListResultsQueryDto extends SortedPageQuery([
  'title',
  'assessment',
  'taken',
  'average',
  'passRate',
  'lastResultAt',
]) {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() assessmentId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;

  @ApiPropertyOptional({ enum: ['application', 'track'] })
  @IsOptional()
  @IsIn(['application', 'track'])
  variant?: string;

  @ApiPropertyOptional({
    enum: AssessmentDistributionStatus,
    enumName: 'AssessmentDistributionStatus',
  })
  @IsOptional()
  @IsEnum(AssessmentDistributionStatus)
  status?: AssessmentDistributionStatus;
}

export class ListPersonResultsQueryDto extends SortedPageQuery([
  'name',
  'score',
  'attempts',
  'completedAt',
]) {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(toBoolean) @IsBoolean() passed?: boolean;
}
