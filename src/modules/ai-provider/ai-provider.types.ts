import type { AiProvider, AssessmentConfig } from '../../config/configuration';

/** One provider with everything needed to call it. The same shape as the environment settings. */
export type AiSettings = AssessmentConfig['ai'];

/** The providers a super admin can choose. `fake` is left out: only the environment can set it. */
export const AI_CHOICES = [
  'google',
  'anthropic',
  'openai',
  'azure-openai',
] as const satisfies readonly AiProvider[];
export type AiChoice = (typeof AI_CHOICES)[number];

export const AI_LABELS: Record<AiProvider, string> = {
  google: 'Google',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'azure-openai': 'Azure OpenAI',
  fake: 'Fake (tests only)',
};

/** Used when no Azure API version is given; the same as the environment's default. */
export const DEFAULT_AZURE_API_VERSION = '2024-10-21';

/** What the settings call "the model": on Azure the deployment names it. */
export const modelOf = (ai: AiSettings): string =>
  ai.provider === 'azure-openai' ? ai.azure.deployment : ai.model;

/** The same provider and key with another model (on Azure, another deployment). */
export const withModel = (ai: AiSettings, model: string): AiSettings =>
  ai.provider === 'azure-openai'
    ? { ...ai, azure: { ...ai.azure, deployment: model } }
    : { ...ai, model };
