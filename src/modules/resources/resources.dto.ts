import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
  registerDecorator,
  ValidateIf,
  type ValidationOptions,
} from 'class-validator';
import { SortedPageQuery } from '../../common/dto/sorting.dto';
import { PlainText, Trim } from '../../common/transformers';
import { MAX_BASE64_LENGTH, MAX_FILE_BYTES, MAX_FILE_LABEL } from '../../common/utils/upload.util';
import { ResourceType } from '../../generated/prisma/enums';

/** Files we store for course material live here; nothing outside it is ever signed. */
export const RESOURCE_KEY_PREFIX = 'resources/';
const STORAGE_KEY = /^resources\/[A-Za-z0-9!\-_.*'()/ ]+$/;

export const isResourceKey = (value: string) => STORAGE_KEY.test(value) && !value.includes('..');

export function isWebUrl(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

const isNullish = (value: unknown) => value === null || value === undefined;

function Check(test: (value: string) => boolean, message: string, options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'check',
      target: target.constructor,
      propertyName,
      options: { message, ...options },
      validator: { validate: (value: unknown) => typeof value === 'string' && test(value) },
    });
}

/** A link to somewhere else, or the key of a file sent through `POST /resources/upload`. */
const IsLinkOrUploadedFile = () =>
  Check(
    (value) => value.length <= 2048 && (isWebUrl(value) || isResourceKey(value)),
    'Enter an http(s) link or upload a file.',
  );

const IsShallowMetadata = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isShallowMetadata',
    target: target.constructor,
    propertyName,
    options: { message: 'Metadata takes up to 20 simple values.' },
    validator: {
      validate(value: unknown) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const entries = Object.entries(value);
        return (
          entries.length <= 20 &&
          entries.every(
            ([key, item]) =>
              key.length <= 100 &&
              (item === null ||
                typeof item === 'number' ||
                typeof item === 'boolean' ||
                (typeof item === 'string' && item.length <= 1000)),
          )
        );
      },
    },
  });

export class ListResourcesQueryDto extends SortedPageQuery([
  'title',
  'type',
  'track',
  'isPublished',
  'createdAt',
]) {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;

  @ApiPropertyOptional({ enum: ResourceType, enumName: 'ResourceType' })
  @IsOptional()
  @IsEnum(ResourceType)
  type?: ResourceType;

  @ApiPropertyOptional({ description: 'Students always get published material only' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === '' ? undefined : value))
  @PlainText()
  @IsString()
  @MaxLength(200)
  search?: string;
}

class ResourceFields {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Bytes' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_FILE_BYTES)
  size?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Seconds' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(86_400)
  duration?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  mimeType?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'An http(s) link to an image' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Trim()
  @Check((value) => value.length <= 2048 && isWebUrl(value), 'Enter an http(s) link.')
  thumbnail?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: {
      oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
      nullable: true,
    },
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsShallowMetadata()
  metadata?: Record<string, string | number | boolean | null> | null;

  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() isPublished?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;
}

export class CreateResourceDto extends ResourceFields {
  @ApiProperty() @PlainText() @IsString() @Length(1, 255) title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ enum: ResourceType, enumName: 'ResourceType' })
  @IsEnum(ResourceType)
  type!: ResourceType;

  @ApiProperty({
    description: 'An http(s) link, or the `key` returned by `POST /resources/upload`',
  })
  @Trim()
  @IsLinkOrUploadedFile()
  url!: string;

  @ApiProperty({ format: 'uuid' }) @IsUUID() trackId!: string;
}

export class UpdateResourceDto extends ResourceFields {
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @Length(1, 255) title?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @PlainText()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ enum: ResourceType, enumName: 'ResourceType' })
  @IsOptional()
  @IsEnum(ResourceType)
  type?: ResourceType;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => !isNullish(value))
  @Trim()
  @IsLinkOrUploadedFile()
  url?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() trackId?: string;
}

export class UploadResourceFileDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() trackId!: string;
  @ApiProperty({ example: 'week-1.pdf' })
  @PlainText()
  @IsString()
  @Length(1, 255)
  fileName!: string;
  @ApiProperty({ example: 'application/pdf' }) @IsString() @MaxLength(120) contentType!: string;

  @ApiProperty({ description: `The file as base64, at most ${MAX_FILE_LABEL}` })
  @IsString()
  @MinLength(1, { message: 'Choose a file to upload.' })
  @MaxLength(MAX_BASE64_LENGTH + 200, { message: `The file is larger than ${MAX_FILE_LABEL}.` })
  base64Data!: string;
}

export class UploadedResourceFileDto {
  @ApiProperty({ description: 'Send this as `url` when creating the resource' }) key!: string;
  @ApiProperty() size!: number;
  @ApiProperty() mimeType!: string;
  @ApiProperty() fileName!: string;
}
