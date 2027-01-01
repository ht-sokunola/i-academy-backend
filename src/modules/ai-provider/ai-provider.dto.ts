import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AI_CHOICES, type AiChoice } from './ai-provider.types';

/** The form sends "" for a field left empty. */
const TrimToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

/** Model and deployment names go into a URL path. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const NAME_MESSAGE = 'Use letters, numbers, dots, dashes, underscores and colons only.';

export class AiProviderSettingsDto {
  @ApiProperty({ enum: AI_CHOICES })
  @IsIn(AI_CHOICES)
  provider!: AiChoice;

  @ApiPropertyOptional({ description: 'Omit to keep the key already in use for this provider' })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(/^[\x21-\x7e]+$/, { message: 'An API key has no spaces or special characters in it.' })
  api_key?: string;

  @ApiPropertyOptional({ description: 'Omit for the provider’s default. Not used by Azure OpenAI' })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NAME, { message: NAME_MESSAGE })
  model?: string;

  @ApiPropertyOptional({
    description: 'Tried when the model stays overloaded. On Azure OpenAI, a second deployment',
  })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NAME, { message: NAME_MESSAGE })
  fallback_model?: string;

  @ApiPropertyOptional({ description: 'Azure OpenAI: https://<resource>.openai.azure.com' })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  endpoint?: string;

  @ApiPropertyOptional({ description: 'Azure OpenAI: the deployment that names the model' })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NAME, { message: NAME_MESSAGE })
  deployment?: string;

  @ApiPropertyOptional({ description: 'Azure OpenAI: defaults to 2024-10-21' })
  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}(-preview)?$/, {
    message: 'An API version looks like 2024-10-21 or 2025-04-01-preview.',
  })
  api_version?: string;
}
