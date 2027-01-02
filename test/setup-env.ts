/**
 * Test configuration is set here, never read from .env files. Connection strings can be
 * overridden by the CI environment (TEST_DATABASE_URL / TEST_REDIS_URL).
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  SWAGGER_ENABLED: 'false',
  WEB_BASE_URL: 'https://portal.test',
  // The frontends allowed to call the API from a browser.
  CORS_ORIGINS: 'https://portal.test',
  DATABASE_URL:
    process.env.TEST_DATABASE_URL ??
    'postgresql://iacademy:iacademy@localhost:5432/i_academy_test?schema=public',
  DATABASE_POOL_MAX: '20',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15',
  JWT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  JWT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  HASH_PEPPER: randomBytes(32).toString('base64url'),
  PASSWORD_BREACH_CHECK: 'off',
  EMAIL_TRANSPORT: 'memory',
  STORAGE_DRIVER: 'memory',
  AI_PROVIDER: 'fake',
  DOCUMENT_READER: 'fake',
});
