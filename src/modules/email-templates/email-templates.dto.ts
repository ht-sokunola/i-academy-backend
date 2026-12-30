import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/dto/pagination.dto';
import { PlainText } from '../../common/transformers';
import { MAX_BASE64_LENGTH, MAX_FILE_LABEL } from '../../common/utils/upload.util';
import { EmailMessageStatus, EmailRecipientType } from '../../generated/prisma/enums';

const BODY_MAX = 20_000;
/** The outbox keeps subjects to 200 characters. */
const SUBJECT_MAX = 200;
export const MAX_ATTACHMENTS = 5;

export class ListEmailTemplatesQueryDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === '' ? undefined : value))
  @PlainText()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class CreateEmailTemplateDto {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) name!: string;
  @ApiProperty() @PlainText() @IsString() @Length(1, SUBJECT_MAX) subject!: string;

  @ApiProperty({
    description:
      'Text, with simple formatting tags and http(s) links. `{{ .Name }}`, `{{ .Email }}`, `{{ .CohortName }}` and `{{ .TrackName }}` are filled in per recipient.',
  })
  @IsString()
  @Length(1, BODY_MAX)
  body!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  placeholders?: string[];
}

export class UpdateEmailTemplateDto {
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @Length(1, 255) name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, SUBJECT_MAX)
  subject?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, BODY_MAX) body?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  placeholders?: string[];
}

export class RecipientFilterDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cohortId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
}

export class EmailAttachmentDto {
  @ApiProperty({ example: 'timetable.pdf' })
  @PlainText()
  @IsString()
  @Length(1, 255)
  fileName!: string;

  @ApiProperty({ example: 'application/pdf' }) @IsString() @MaxLength(120) contentType!: string;

  @ApiProperty({ description: 'The file as base64' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BASE64_LENGTH + 200, { message: `The file is larger than ${MAX_FILE_LABEL}.` })
  base64Data!: string;
}

export class SendEmailDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Or send `subject` and `body`' })
  @IsOptional()
  @IsUUID()
  templateId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @Length(1, SUBJECT_MAX)
  subject?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, BODY_MAX) body?: string;

  @ApiProperty({ enum: EmailRecipientType, enumName: 'EmailRecipientType' })
  @IsEnum(EmailRecipientType)
  recipientType!: EmailRecipientType;

  @ApiPropertyOptional({ type: RecipientFilterDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RecipientFilterDto)
  recipientFilter?: RecipientFilterDto;

  @ApiPropertyOptional({
    type: [EmailAttachmentDto],
    description: `Up to ${MAX_ATTACHMENTS} files, ${MAX_FILE_LABEL} in total`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ATTACHMENTS)
  @ValidateNested({ each: true })
  @Type(() => EmailAttachmentDto)
  attachments?: EmailAttachmentDto[];
}

export class ListEmailMessagesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: EmailMessageStatus, enumName: 'EmailMessageStatus' })
  @IsOptional()
  @IsEnum(EmailMessageStatus)
  status?: EmailMessageStatus;
}
