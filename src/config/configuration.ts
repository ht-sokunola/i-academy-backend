import { registerAs } from '@nestjs/config';

const pem = (value: string | undefined): string => (value ?? '').replace(/\\n/g, '\n');
const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const appConfig = registerAs('app', () => ({
  env: process.env.NODE_ENV as 'development' | 'test' | 'staging' | 'production',
  port: Number(process.env.PORT),
  logLevel: process.env.LOG_LEVEL as string,
  corsOrigins: list(process.env.CORS_ORIGINS),
  trustProxy: Number(process.env.TRUST_PROXY),
  swaggerEnabled: String(process.env.SWAGGER_ENABLED) === 'true',
  /** The portal frontend; links in emails (reset password, apply, set up account) point here. */
  webBaseUrl: (process.env.WEB_BASE_URL as string).replace(/\/$/, ''),
}));

export const dbConfig = registerAs('db', () => ({
  url: process.env.DATABASE_URL as string,
  poolMax: Number(process.env.DATABASE_POOL_MAX),
}));

export const redisConfig = registerAs('redis', () => ({
  url: process.env.REDIS_URL as string,
}));

export const authConfig = registerAs('auth', () => ({
  privateKey: pem(process.env.JWT_PRIVATE_KEY),
  publicKey: pem(process.env.JWT_PUBLIC_KEY),
  keyId: process.env.JWT_KEY_ID as string,
  /** Rotation: the retired verification key stays trusted until its tokens have expired. */
  previousPublicKey: pem(process.env.JWT_PREVIOUS_PUBLIC_KEY) || null,
  previousKeyId: process.env.JWT_PREVIOUS_KEY_ID || null,
  issuer: process.env.JWT_ISSUER as string,
  audience: process.env.JWT_AUDIENCE as string,
  accessTokenTtlSeconds: Number(process.env.ACCESS_TOKEN_TTL_SECONDS),
  refreshIdleHours: Number(process.env.REFRESH_IDLE_HOURS),
  refreshAbsoluteDays: Number(process.env.REFRESH_ABSOLUTE_DAYS),
  /** Link in the "set up your account" email sent to invited staff and tutors. */
  setupTtlHours: Number(process.env.SETUP_TTL_HOURS),
  resetTtlMinutes: Number(process.env.RESET_TTL_MINUTES),
  /** Link in the "complete your application" email. */
  applicationLinkTtlHours: Number(process.env.APPLICATION_LINK_TTL_HOURS),
  maxFailedLogins: Number(process.env.MAX_FAILED_LOGINS),
  /** OAuth client id that Google ID tokens must be issued for; empty disables Google sign-in. */
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  /** App registration that Microsoft ID tokens must be issued for; empty disables Microsoft sign-in. */
  microsoftClientId: process.env.MICROSOFT_CLIENT_ID ?? '',
  /** The one directory (tenant) whose accounts may sign in. Never `common` or `organizations`. */
  microsoftTenantId: process.env.MICROSOFT_TENANT_ID ?? '',
}));

export const securityConfig = registerAs('security', () => ({
  encryptionKey: process.env.APP_ENCRYPTION_KEY as string,
  previousEncryptionKeys: list(process.env.APP_ENCRYPTION_KEY_PREVIOUS),
  hashPepper: process.env.HASH_PEPPER as string,
  passwordBreachCheck: process.env.PASSWORD_BREACH_CHECK as 'hibp' | 'off',
  hibpApiUrl: process.env.HIBP_API_URL as string,
  hibpTimeoutMs: Number(process.env.HIBP_TIMEOUT_MS),
}));

export const emailConfig = registerAs('email', () => ({
  transport: process.env.EMAIL_TRANSPORT as 'smtp' | 'log' | 'memory',
  smtpUrl: process.env.SMTP_URL ?? '',
  from: process.env.EMAIL_FROM as string,
  replyTo: process.env.EMAIL_REPLY_TO ?? '',
  /**
   * The mailbox emails tell people to write to ("please contact …"). A shared mailbox, not a
   * person. Empty falls back to the reply-to address, then to the sender's.
   */
  supportAddress: process.env.EMAIL_SUPPORT_ADDRESS ?? '',
  ratePerSecond: Number(process.env.EMAIL_RATE_PER_SECOND),
  concurrency: Number(process.env.EMAIL_CONCURRENCY),
  /** IANA timezone used to render dates and times in outbound emails. */
  timezone: process.env.EMAIL_TIMEZONE as string,
}));

export const storageConfig = registerAs('storage', () => ({
  driver: process.env.STORAGE_DRIVER as 's3' | 'disk' | 'memory',
  /** Only for `disk`: where files are kept. The API and the worker must share it. */
  directory: process.env.STORAGE_DIRECTORY as string,
  bucket: process.env.S3_BUCKET_NAME ?? '',
  region: process.env.AWS_REGION ?? '',
  /** Only for S3-compatible stores such as MinIO; leave empty for AWS. */
  endpoint: process.env.S3_ENDPOINT ?? '',
}));

export const AI_PROVIDERS = ['google', 'anthropic', 'openai', 'azure-openai', 'fake'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** Used when `AI_MODEL` is not set. Azure names its model by deployment, so it has none. */
export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  google: 'gemini-3.8-flash',
  anthropic: 'claude-opus-5-6',
  openai: 'gpt-6.3-astra',
  'azure-openai': '',
  fake: '',
};

/**
 * Used when `AI_FALLBACK_MODEL` is not set. Google's newest model is often overloaded for hours,
 * and the one before it is not.
 */
const DEFAULT_AI_FALLBACKS: Partial<Record<AiProvider, string>> = { google: 'gemini-3.6-flash' };

/** `azure openai` and `azure_openai` are accepted as spellings of `azure-openai`. */
export const normaliseAiProvider = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');

const aiProvider = () => normaliseAiProvider(process.env.AI_PROVIDER as string) as AiProvider;

export const assessmentConfig = registerAs('assessment', () => ({
  /**
   * Who writes assessment questions and reads documents, and with which key and model. Applies
   * until the super admin saves a choice in the portal: read it through `AiProviderService`.
   */
  ai: {
    provider: aiProvider(),
    apiKey: process.env.AI_PROVIDER_KEY || process.env.ANTHROPIC_API_KEY || '',
    model: process.env.AI_MODEL || DEFAULT_AI_MODELS[aiProvider()],
    /** Tried when the model stays overloaded; a second deployment on Azure. Empty: none. */
    fallbackModel: process.env.AI_FALLBACK_MODEL || (DEFAULT_AI_FALLBACKS[aiProvider()] ?? ''),
    azure: {
      endpoint: process.env.AZURE_OPENAI_ENDPOINT ?? '',
      deployment: process.env.AZURE_OPENAI_DEPLOYMENT ?? '',
      apiVersion: process.env.AZURE_OPENAI_API_VERSION as string,
    },
  },
  /** Reminder, expired and results emails to applicants. */
  notices: {
    enabled: process.env.ASSESSMENT_NOTICES_ENABLED === 'true',
    reminderDays: Number(process.env.ASSESSMENT_REMINDER_DAYS),
  },
  autogen: {
    enabled: process.env.ASSESSMENT_AUTOGEN_ENABLED === 'true',
    difficulty: process.env.ASSESSMENT_AUTOGEN_DIFFICULTY as string,
    candidateLevel: process.env.ASSESSMENT_AUTOGEN_CANDIDATE_LEVEL as string,
    questionType: process.env.ASSESSMENT_AUTOGEN_QUESTION_TYPE as string,
    timeLimitMinutes: Number(process.env.ASSESSMENT_AUTOGEN_TIME_LIMIT_MINUTES),
    passingScore: Number(process.env.ASSESSMENT_AUTOGEN_PASSING_SCORE),
    maxAttempts: Number(process.env.ASSESSMENT_AUTOGEN_MAX_ATTEMPTS),
    proctored: process.env.ASSESSMENT_AUTOGEN_PROCTORED === 'true',
  },
}));

export const documentsConfig = registerAs('documents', () => ({
  /** `fake` reads nothing and needs no service; production refuses it. */
  reader: process.env.DOCUMENT_READER as 'ocr' | 'fake',
  ocr: { url: process.env.OCR_API_URL ?? '', apiKey: process.env.OCR_API_KEY ?? '' },
  /**
   * Read every application document the portal marks for a check (at upload and on "Run
   * document verification") without an admin submitting each one. On by default once the OCR
   * service is set up.
   */
  autoVerify: process.env.DOCUMENT_VERIFICATION_AUTO
    ? process.env.DOCUMENT_VERIFICATION_AUTO === 'true'
    : Boolean(process.env.OCR_API_URL),
}));

export const notificationsConfig = registerAs('notifications', () => ({
  /** How long before a meeting starts its reminder email goes out. 0 sends none. */
  meetingReminderMinutes: Number(process.env.MEETING_REMINDER_MINUTES),
}));

export const allConfigs = [
  appConfig,
  dbConfig,
  redisConfig,
  authConfig,
  securityConfig,
  emailConfig,
  storageConfig,
  assessmentConfig,
  documentsConfig,
  notificationsConfig,
];

export type AppConfig = ReturnType<typeof appConfig>;
export type DbConfig = ReturnType<typeof dbConfig>;
export type RedisConfig = ReturnType<typeof redisConfig>;
export type AuthConfig = ReturnType<typeof authConfig>;
export type SecurityConfig = ReturnType<typeof securityConfig>;
export type EmailConfig = ReturnType<typeof emailConfig>;
export type StorageConfig = ReturnType<typeof storageConfig>;
export type AssessmentConfig = ReturnType<typeof assessmentConfig>;
export type DocumentsConfig = ReturnType<typeof documentsConfig>;
export type NotificationsConfig = ReturnType<typeof notificationsConfig>;
