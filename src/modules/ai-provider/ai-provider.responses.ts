import { ApiProperty } from '@nestjs/swagger';

export class AiProviderStateDto {
  @ApiProperty() label!: string;
  @ApiProperty({ description: 'Whether anything is saved for it' }) configured!: boolean;
  @ApiProperty({
    enum: ['saved', 'environment'],
    nullable: true,
    description: 'Where its key would come from. Never the key',
  })
  key!: 'saved' | 'environment' | null;
  @ApiProperty({ description: 'Empty when the default is used' }) model!: string;
  @ApiProperty() default_model!: string;
  @ApiProperty() fallback_model!: string;
}

export class AzureProviderStateDto extends AiProviderStateDto {
  @ApiProperty() endpoint!: string;
  @ApiProperty() deployment!: string;
  @ApiProperty() api_version!: string;
  @ApiProperty() default_api_version!: string;
}

export class AiProvidersDto {
  @ApiProperty({ type: AiProviderStateDto }) google!: AiProviderStateDto;
  @ApiProperty({ type: AiProviderStateDto }) anthropic!: AiProviderStateDto;
  @ApiProperty({ type: AiProviderStateDto }) openai!: AiProviderStateDto;
  @ApiProperty({ type: AzureProviderStateDto }) 'azure-openai'!: AzureProviderStateDto;
}

export class AiEnvironmentDto {
  @ApiProperty() provider!: string;
  @ApiProperty() label!: string;
  @ApiProperty() model!: string;
  @ApiProperty() fallback_model!: string;
  @ApiProperty() configured!: boolean;
}

export class AiProviderSettingsViewDto {
  @ApiProperty({ enum: ['saved', 'environment'], description: 'Which settings apply now' })
  source!: 'saved' | 'environment';
  @ApiProperty() provider!: string;
  @ApiProperty() model!: string;
  @ApiProperty() fallback_model!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Why the saved choice cannot be used, when it cannot',
  })
  problem!: string | null;
  @ApiProperty({ type: AiProvidersDto }) providers!: AiProvidersDto;
  @ApiProperty({ type: AiEnvironmentDto, description: 'What applies when nothing is saved' })
  environment!: AiEnvironmentDto;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updated_at!: string | null;
}

export class SavedAiProviderDto extends AiProviderSettingsViewDto {
  @ApiProperty({ description: 'False when the provider was too busy to check the key and model' })
  verified!: boolean;
}

export class AiProviderTestDto {
  @ApiProperty() provider!: string;
  @ApiProperty() model!: string;
  @ApiProperty() ok!: boolean;
}
