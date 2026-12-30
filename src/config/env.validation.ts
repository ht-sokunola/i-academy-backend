import * as Joi from 'joi';

/**
 * Boot-time environment validation.
 * The app refuses to start and names the offending variable when anything is missing or invalid.
 */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'staging', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3009),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  CORS_ORIGINS: Joi.string().allow('').default(''),
  TRUST_PROXY: Joi.number().integer().min(0).default(1),
  // API docs are off in production unless explicitly enabled (smaller attack surface).
  SWAGGER_ENABLED: Joi.boolean().when('NODE_ENV', {
    is: 'production',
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
    .when('NODE_ENV', { is: 'production', then: Joi.valid('hibp') }),
  HIBP_API_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .default('https://api.pwnedpasswords.com'),
  HIBP_TIMEOUT_MS: Joi.number().integer().min(200).max(10_000).default(3000),

  EMAIL_TRANSPORT: Joi.string()
    .valid('smtp', 'log', 'memory')
    .default('smtp')
    .when('NODE_ENV', { is: 'production', then: Joi.valid('smtp') }),
  SMTP_URL: Joi.string().when('EMAIL_TRANSPORT', {
    is: 'smtp',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  EMAIL_FROM: Joi.string().default('Heirs Tech Academy <no-reply@i-academy.local>'),
  EMAIL_REPLY_TO: Joi.string().allow('').default(''),
  // Worker throughput: keep the rate at or below the provider's send limit.
  EMAIL_RATE_PER_SECOND: Joi.number().integer().min(1).max(1000).default(10),
  EMAIL_CONCURRENCY: Joi.number().integer().min(1).max(200).default(5),
  EMAIL_TIMEZONE: Joi.string().default('Africa/Lagos'),

  // Files (avatars, documents, course material). `memory` keeps them in the process: tests only.
  STORAGE_DRIVER: Joi.string()
    .valid('s3', 'memory')
    .default('s3')
    .when('NODE_ENV', { is: 'production', then: Joi.valid('s3') }),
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

  // Assessment questions are written by Claude in the worker. `fake` returns canned questions
  // without calling anything: tests and local runs without a key only.
  ASSESSMENT_GENERATOR: Joi.string()
    .valid('claude', 'fake')
    .default('claude')
    .when('NODE_ENV', { is: 'production', then: Joi.valid('claude') }),
  ANTHROPIC_API_KEY: Joi.string().when('ASSESSMENT_GENERATOR', {
    is: 'claude',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  ASSESSMENT_AI_MODEL: Joi.string().default('claude-opus-5-6'),

  // The entry test made automatically for each track of a cohort that becomes active.
  ASSESSMENT_NOTICES_ENABLED: Joi.boolean().default(true),
  ASSESSMENT_REMINDER_DAYS: Joi.number().integer().min(1).max(30).default(3),
  ASSESSMENT_AUTOGEN_ENABLED: Joi.boolean().default(true),
  ASSESSMENT_AUTOGEN_DIFFICULTY: Joi.string()
    .valid('beginner', 'intermediate', 'advanced')
    .default('intermediate'),
  ASSESSMENT_AUTOGEN_CANDIDATE_LEVEL: Joi.string()
    .valid('beginner', 'intermediate', 'advanced')
    .default('beginner'),
  ASSESSMENT_AUTOGEN_QUESTION_TYPE: Joi.string()
    .valid('multiple_choice', 'true_false', 'mixed')
    .default('multiple_choice'),
  ASSESSMENT_AUTOGEN_NUM_QUESTIONS: Joi.number().integer().min(1).max(100).default(20),
  ASSESSMENT_AUTOGEN_TIME_LIMIT_MINUTES: Joi.number().integer().min(1).max(600).default(30),
  ASSESSMENT_AUTOGEN_PASSING_SCORE: Joi.number().integer().min(0).max(100).default(50),
  ASSESSMENT_AUTOGEN_MAX_ATTEMPTS: Joi.number().integer().min(1).max(10).default(1),
  ASSESSMENT_AUTOGEN_PROCTORED: Joi.boolean().default(true),
});
