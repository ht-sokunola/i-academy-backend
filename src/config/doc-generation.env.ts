import { generateKeyPairSync, randomBytes } from 'node:crypto';

/**
 * `openapi:export` builds the Nest app in preview mode (no connections, no providers run) only to
 * read route and DTO metadata, but importing `AppModule` still runs boot-time config validation.
 * CI has no `.env`, so fill any missing required variable with a throwaway value. Values that are
 * already set (e.g. a developer's `.env`) are left alone; nothing here is ever used to connect.
 */
export function applyDocGenerationEnv(): void {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const placeholders: Record<string, string> = {
    NODE_ENV: 'development',
    WEB_BASE_URL: 'https://example.invalid',
    DATABASE_URL: 'postgresql://openapi@localhost:5432/openapi',
    REDIS_URL: 'redis://localhost:6379/0',
    JWT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    JWT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    HASH_PEPPER: randomBytes(32).toString('base64url'),
    EMAIL_TRANSPORT: 'log',
    STORAGE_DRIVER: 'memory',
    AI_PROVIDER: 'fake',
    DOCUMENT_READER: 'fake',
  };
  for (const [key, value] of Object.entries(placeholders)) {
    if (!process.env[key]) process.env[key] = value;
  }
}
