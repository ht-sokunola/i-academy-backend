import { applyDocGenerationEnv } from './doc-generation.env';
import { envValidationSchema } from './env.validation';

const KEY = Buffer.alloc(32, 1).toString('base64');
/** A complete set for a deployed service; each test changes what it is about. */
const DEPLOYED = {
  NODE_ENV: 'production',
  WEB_BASE_URL: 'https://portal.example',
  DATABASE_URL: 'postgresql://u@db:5432/app',
  REDIS_URL: 'redis://cache:6379/0',
  JWT_PRIVATE_KEY: 'private',
  JWT_PUBLIC_KEY: 'public',
  APP_ENCRYPTION_KEY: KEY,
  HASH_PEPPER: 'p'.repeat(32),
  SMTP_URL: 'smtp://mail:25',
  S3_BUCKET_NAME: 'files',
  AWS_REGION: 'eu-west-1',
  AI_PROVIDER: 'anthropic',
  AI_PROVIDER_KEY: 'key',
};
type Env = Record<string, string | undefined>;

const check = (env: Env) => {
  const result = envValidationSchema.validate(env, { abortEarly: false, allowUnknown: true });
  return {
    value: result.value as Record<string, unknown>,
    faults: (result.error?.details ?? []).map((detail) => String(detail.path[0])),
    message: result.error?.message ?? '',
  };
};

describe('environment validation', () => {
  it('accepts a complete deployed configuration, with the API docs off', () => {
    for (const NODE_ENV of ['staging', 'production']) {
      const { faults, value } = check({ ...DEPLOYED, NODE_ENV });
      expect({ NODE_ENV, faults }).toEqual({ NODE_ENV, faults: [] });
      expect(value.SWAGGER_ENABLED).toBe(false);
    }
    expect(check({ ...DEPLOYED, NODE_ENV: 'development' }).value.SWAGGER_ENABLED).toBe(true);
  });

  it('refuses to start when NODE_ENV is missing, empty or unknown', () => {
    for (const NODE_ENV of [undefined, '', 'prod', 'Production', 'local']) {
      const { faults, message } = check({ ...DEPLOYED, NODE_ENV });
      expect({ NODE_ENV, faults }).toEqual({
        NODE_ENV,
        faults: expect.arrayContaining(['NODE_ENV']),
      });
      expect(message).toContain('NODE_ENV');
    }
  });

  it('holds staging to the same real services as production', () => {
    const stand = {
      EMAIL_TRANSPORT: 'log',
      STORAGE_DRIVER: 'memory',
      PASSWORD_BREACH_CHECK: 'off',
    };
    for (const NODE_ENV of ['staging', 'production']) {
      expect(check({ ...DEPLOYED, ...stand, NODE_ENV }).faults.sort()).toEqual(
        Object.keys(stand).sort(),
      );
    }
    for (const NODE_ENV of ['development', 'test']) {
      expect(check({ ...DEPLOYED, ...stand, NODE_ENV }).faults).toEqual([]);
    }
    expect(check({ ...DEPLOYED, STORAGE_DRIVER: 'disk' }).faults).toEqual(['STORAGE_DRIVER']);
  });

  it('is satisfied by the placeholders the OpenAPI export runs on', () => {
    const before = { ...process.env };
    try {
      process.env = {};
      applyDocGenerationEnv();
      expect(check(process.env).faults).toEqual([]);
    } finally {
      process.env = before;
    }
  });
});
