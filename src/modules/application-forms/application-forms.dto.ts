import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { PlainText } from '../../common/transformers';

export const FIELD_TYPES = [
  'text',
  'email',
  'number',
  'tel',
  'textarea',
  'select',
  'multiselect',
  'radio',
  'checkbox',
  'date',
  'file',
] as const;
export const OPTION_SOURCES = ['manual', 'api', 'csv'] as const;

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;

export class ListApplicationFormsQueryDto extends SortedPageQuery([
  'name',
  'createdAt',
  'status',
  'applications',
]) {
  @ApiPropertyOptional({ description: 'Only forms that are (or are not) in use' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ description: 'Matches the name or description' })
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 200)
  search?: string;
}

/** Rules the form page applies as the applicant types. Numbers arrive as text from the builder. */
export class FieldValidationDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() required?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) minLength?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) maxLength?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) min?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) max?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) pattern?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(500)
  customMessage?: string;

  @ApiPropertyOptional({ example: '.pdf,.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  acceptedFiles?: string;
}

export class FieldOptionDto {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) label!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) value!: string;
}

/** Where the form builder loads a field's options from. Only admins ever see this back. */
export class FieldApiConfigDto {
  @ApiProperty() @IsString() @MaxLength(2000) url!: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;
  @ApiProperty() @IsString() @MaxLength(255) responsePath!: string;
}

export class FormFieldDto {
  @ApiProperty({ example: 'field-1735550000000' })
  @IsString()
  @Length(1, 100)
  id!: string;

  @ApiProperty({ enum: FIELD_TYPES })
  @IsIn(FIELD_TYPES)
  type!: (typeof FIELD_TYPES)[number];

  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Give every field a label.' })
  label!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(255)
  placeholder?: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(500) helpText?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() required?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) order?: number;
  @ApiPropertyOptional({ enum: [1, 2, 3, 4] }) @IsOptional() @IsIn([1, 2, 3, 4]) colSpan?: number;

  @ApiPropertyOptional({ description: 'A field the portal itself relies on, such as the track' })
  @IsOptional()
  @IsBoolean()
  isSystem?: boolean;

  @ApiPropertyOptional({ type: FieldValidationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FieldValidationDto)
  validation?: FieldValidationDto;

  @ApiPropertyOptional({ type: [FieldOptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => FieldOptionDto)
  options?: FieldOptionDto[];

  @ApiPropertyOptional({ enum: OPTION_SOURCES })
  @IsOptional()
  @IsIn(OPTION_SOURCES)
  optionsSource?: (typeof OPTION_SOURCES)[number];

  @ApiPropertyOptional({ type: FieldApiConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => FieldApiConfigDto)
  apiConfig?: FieldApiConfigDto;
}

export class CreateApplicationFormDto {
  @ApiProperty()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a name for the form.' })
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(1024)
  description?: string;

  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;

  @ApiProperty({ type: [FormFieldDto] })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => FormFieldDto)
  fields!: FormFieldDto[];
}

export class UpdateApplicationFormDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, 255, { message: 'Enter a name for the form.' })
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(1024)
  description?: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;

  @ApiPropertyOptional({ type: [FormFieldDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => FormFieldDto)
  fields?: FormFieldDto[];
}

export class FormCohortDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty() acceptingApplications!: boolean;
}

export class ApplicationFormDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ type: [FormFieldDto] }) fields!: FormFieldDto[];
  @ApiPropertyOptional({ type: [FormCohortDto], description: 'Admins only, on a single form' })
  cohorts?: FormCohortDto[];
  @ApiPropertyOptional({ description: 'Admins only' }) cohortsCount?: number;
  @ApiPropertyOptional({ description: 'Admins only' }) applicationsCount?: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
