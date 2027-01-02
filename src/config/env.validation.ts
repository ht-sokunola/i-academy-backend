import * as Joi from 'joi';
import { AI_PROVIDERS, normaliseAiProvider } from './configuration';

/** Real people's data lives in both, so neither may run with a stand-in for a real service. */
const DEPLOYED = Joi.valid('staging', 'production').required();

/** In a `when`, a plain `valid()` only adds to the values already allowed; this replaces them. */
const only = (value: string) => Joi.valid(Joi.override, value);

/**
 * Boot-time environment validation.
 * The app refuses to start and names the offending variable when anything is missing or invalid.
 */
export const envValidationSchema = Joi.object({
  // No default: an unset value must stop the service, not start it with development's
  // conveniences (link tokens in responses, API docs, emails to the log).
  NODE_ENV: Joi.string().valid('development', 'test', 'staging', 'production').required().messages({
    'any.required': '"NODE_ENV" is required: set it to development, test, staging or production',
  }),
  PORT: Joi.number().port().default(3009),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  CORS_ORIGINS: Joi.string().allow('').default(''),
  TRUST_PROXY: Joi.number().integer().min(0).default(1),
  // API docs are off in staging and production unless explicitly enabled (smaller attack surface).
  SWAGGER_ENABLED: Joi.boolean().when('NODE_ENV', {
    is: DEPLOYED,
    then: Joi.boolean().default(false),
    otherwise: Joi.boolean().default(true),
  }),
  WEB_BASE_URL: Joi.string().uri().required(),

  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  DATABASE_POOL_MAX: Joi.number().integer().min(1).max(200).default(10),
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .required(),

  JWT_PRIVATE_KEY: Joi.string().required(),
  JWT_PUBLIC_KEY: Joi.string().required(),
  JWT_KEY_ID: Joi.string().max(64).default('i-academy-1'),
  // Key rotation: both or neither; ids must differ.
  JWT_PREVIOUS_PUBLIC_KEY: Joi.string().optional().allow(''),
  JWT_PREVIOUS_KEY_ID: Joi.string()
    .max(64)
    .when('JWT_PREVIOUS_PUBLIC_KEY', {
      is: Joi.string().min(1).required(),
      then: Joi.required().invalid(Joi.ref('JWT_KEY_ID')),
      otherwise: Joi.optional().allow(''),
    }),
  JWT_ISSUER: Joi.string().default('i-academy-api'),
  JWT_AUDIENCE: Joi.string().default('i-academy-portal'),
  ACCESS_TOKEN_TTL_SECONDS: Joi.number().integer().min(60).max(3600).default(900),
  REFRESH_IDLE_HOURS: Joi.number().integer().min(1).max(72).default(12),
  REFRESH_ABSOLUTE_DAYS: Joi.number().integer().min(1).max(30).default(7),
  SETUP_TTL_HOURS: Joi.number().integer().min(1).max(336).default(48),
  RESET_TTL_MINUTES: Joi.number().integer().min(5).max(240).default(60),
  APPLICATION_LINK_TTL_HOURS: Joi.number().integer().min(1).max(168).default(24),
  MAX_FAILED_LOGINS: Joi.number().integer().min(3).max(20).default(5),
  GOOGLE_CLIENT_ID: Joi.string().allow('').default(''),
  MICROSOFT_CLIENT_ID: Joi.string().allow('').default(''),
  // A directory id, not `common`: tokens from other tenants carry emails nobody verified.
  MICROSOFT_TENANT_ID: Joi.string().guid().allow('').default('').messages({
    'string.guid':
      '"MICROSOFT_TENANT_ID" must be the directory (tenant) id, not a name or "common"',
  }),

  APP_ENCRYPTION_KEY: Joi.string().base64().length(44).required(),
  // Comma-separated retired keys, still accepted for decryption while old outbox rows drain.
  APP_ENCRYPTION_KEY_PREVIOUS: Joi.string()
    .pattern(/^[A-Za-z0-9+/]{43}=(,[A-Za-z0-9+/]{43}=)*$/)
    .optional()
    .allow(''),
  HASH_PEPPER: Joi.string().min(32).required(),
  // Breached-password check when a password is set (HIBP k-anonymity range API).
  PASSWORD_BREACH_CHECK: Joi.string()
    .valid('hibp', 'off')
    .default('hibp')
    .when('NODE_ENV', { is: DEPLOYED, then: only('hibp') }),
  HIBP_API_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .default('https://api.pwnedpasswords.com'),
  HIBP_TIMEOUT_MS: Joi.number().integer().min(200).max(10_000).default(3000),

  EMAIL_TRANSPORT: Joi.string()
    .valid('smtp', 'log', 'memory')
    .default('smtp')
    .when('NODE_ENV', { is: DEPLOYED, then: only('smtp') }),
  SMTP_URL: Joi.string().when('EMAIL_TRANSPORT', {
    is: 'smtp',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  EMAIL_FROM: Joi.string().default('Heirs Tech Academy <no-reply@i-academy.local>'),
  EMAIL_REPLY_TO: Joi.string().allow('').default(''),
  EMAIL_SUPPORT_ADDRESS: Joi.string().email({ tlds: false }).allow('').default(''),
  // Worker throughput: keep the rate at or below the provider's send limit.
  EMAIL_RATE_PER_SECOND: Joi.number().integer().min(1).max(1000).default(10),
  EMAIL_CONCURRENCY: Joi.number().integer().min(1).max(200).default(5),
  EMAIL_TIMEZONE: Joi.string().default('Africa/Lagos'),

  // Files (avatars, documents, course material). `disk` keeps them in a folder:
  // local work only. `memory` keeps them in the process: tests only.
  STORAGE_DRIVER: Joi.string()
    .valid('s3', 'disk', 'memory')
    .default('s3')
    .when('NODE_ENV', { is: DEPLOYED, then: only('s3') }),
  STORAGE_DIRECTORY: Joi.string().default('.local-files'),
  S3_BUCKET_NAME: Joi.string().when('STORAGE_DRIVER', {
    is: 's3',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  AWS_REGION: Joi.string().when('STORAGE_DRIVER', {
    is: 's3',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .allow('')
    .default(''),

  // Who writes assessment questions in the worker. `fake` returns canned questions without
  // calling anything: tests and local runs without a key only.
  AI_PROVIDER: Joi.string()
    .custom((value: string, helpers) => {
      const provider = normaliseAiProvider(value);
      return (AI_PROVIDERS as readonly string[]).includes(provider)
        ? provider
        : helpers.error('any.only');
    })
    .default('google')
    .when('NODE_ENV', { is: 'production', then: Joi.invalid('fake') })
    .messages({
      'any.only': '"AI_PROVIDER" must be one of google, anthropic, openai, azure-openai, fake',
      'any.invalid': '"AI_PROVIDER" cannot be fake in production',
    }),
  // The key for that provider. `ANTHROPIC_API_KEY` is still read when the provider is anthropic.
  AI_PROVIDER_KEY: Joi.string()
    .allow('')
    .when('AI_PROVIDER', {
      is: Joi.valid('fake', 'anthropic'),
      then: Joi.optional(),
      otherwise: Joi.string().min(1).required(),
    }),
  ANTHROPIC_API_KEY: Joi.string()
    .allow('')
    .when('AI_PROVIDER', {
      is: 'anthropic',
      then: Joi.when('AI_PROVIDER_KEY', {
        is: Joi.string().min(1).required(),
        then: Joi.optional(),
        otherwise: Joi.string().min(1).required(),
      }),
      otherwise: Joi.optional(),
    }),
  // Optional: each provider has a default model. Azure uses the deployment below instead.
  AI_MODEL: Joi.string().allow('').default(''),
  // Optional: a second model of the same provider (on Azure a second deployment), tried when
  // the first stays overloaded.
  AI_FALLBACK_MODEL: Joi.string().allow('').default(''),
  AZURE_OPENAI_ENDPOINT: Joi.string()
    .uri({ scheme: ['https'] })
    .when('AI_PROVIDER', {
      is: 'azure-openai',
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  AZURE_OPENAI_DEPLOYMENT: Joi.string().when('AI_PROVIDER', {
    is: 'azure-openai',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  AZURE_OPENAI_API_VERSION: Joi.string().default('2024-10-21'),
  // The OCR service reads uploaded documents. Without an address a person checks each one.
  DOCUMENT_READER: Joi.string()
    .valid('ocr', 'fake')
    .default('ocr')
    .when('NODE_ENV', { is: DEPLOYED, then: only('ocr') }),
  // Identity documents travel to this address, so a deployed server only accepts https.
  OCR_API_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .allow('')
    .when('NODE_ENV', { is: DEPLOYED, then: Joi.string().uri({ scheme: 'https' }).allow('') }),
  OCR_API_KEY: Joi.string()
    .allow('')
    .when('OCR_API_URL', {
      is: Joi.string().min(1).required(),
      then: Joi.string().min(1).required(),
    }),
  DOCUMENT_VERIFICATION_AUTO: Joi.boolean().empty(''),

  // The entry test made automatically for each track of a cohort that becomes active.
  ASSESSMENT_NOTICES_ENABLED: Joi.boolean().default(true),
  ASSESSMENT_REMINDER_DAYS: Joi.number().integer().min(1).max(30).default(3),
  // Minutes before a meeting starts that its reminder email is sent; 0 turns reminders off.
  MEETING_REMINDER_MINUTES: Joi.number().integer().min(0).max(1440).default(60),
  ASSESSMENT_AUTOGEN_ENABLED: Joi.boolean().default(true),
  ASSESSMENT_AUTOGEN_DIFFICULTY: Joi.string()
    .valid('beginner', 'intermediate', 'advanced')
    .default('intermediate'),
  ASSESSMENT_AUTOGEN_CANDIDATE_LEVEL: Joi.string()
    .valid('beginner', 'intermediate', 'advanced')
    .default('beginner'),
  ASSESSMENT_AUTOGEN_QUESTION_TYPE: Joi.string()
    .valid('multiple_choice', 'multiple_selection', 'true_false', 'short_answer', 'mixed')
    .default('multiple_choice'),
  ASSESSMENT_AUTOGEN_TIME_LIMIT_MINUTES: Joi.number().integer().min(1).max(600).default(30),
  ASSESSMENT_AUTOGEN_PASSING_SCORE: Joi.number().integer().min(0).max(100).default(50),
  ASSESSMENT_AUTOGEN_MAX_ATTEMPTS: Joi.number().integer().min(1).max(10).default(1),
  ASSESSMENT_AUTOGEN_PROCTORED: Joi.boolean().default(true),
});
