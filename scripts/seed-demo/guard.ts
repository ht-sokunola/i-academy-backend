/** The checks the demo seed makes before it touches a database. No database access here. */
import { randomBytes, randomInt } from 'node:crypto';

export class SeedRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedRefusedError';
  }
}

export interface SeedTarget {
  host: string;
  port: string;
  database: string;
}

/** Where a connection string points, without the user name or password. */
export function describeTarget(databaseUrl: string): SeedTarget {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new SeedRefusedError('DATABASE_URL is not a valid connection string.');
  }
  return {
    host: url.hostname || 'localhost',
    port: url.port || '5432',
    database: decodeURIComponent(url.pathname.replace(/^\//, '')) || '(default)',
  };
}

/** Refuses production, and anything not asked for outright. Returns where it will write. */
export function assertMayRun(env: NodeJS.ProcessEnv): SeedTarget {
  if ((env.NODE_ENV ?? '').toLowerCase() === 'production') {
    throw new SeedRefusedError(
      'Refusing to run: NODE_ENV is "production". Demo data is for local and test databases only.',
    );
  }
  if (env.SEED_DEMO !== 'true') {
    throw new SeedRefusedError(
      'Refusing to run: set SEED_DEMO=true to confirm you want demo data in this database.',
    );
  }
  if (!env.DATABASE_URL) {
    throw new SeedRefusedError('Refusing to run: DATABASE_URL is not set.');
  }
  return describeTarget(env.DATABASE_URL);
}

const STRONG = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/];

/** The portal's own rule: 8 or more characters with upper case, lower case, a number, a symbol. */
export function assertUsablePassword(password: string): void {
  if (password.length < 8 || password.length > 128 || STRONG.some((rule) => !rule.test(password))) {
    throw new SeedRefusedError(
      'SEED_DEMO_PASSWORD must be 8 to 128 characters with upper case, lower case, a number and a symbol.',
    );
  }
}

/** A random password that meets the rule above. */
export function generatePassword(): string {
  const pick = (alphabet: string) => alphabet[randomInt(alphabet.length)];
  return [
    randomBytes(15).toString('base64url'),
    pick('abcdefghijkmnpqrstuvwxyz'),
    pick('ABCDEFGHJKLMNPQRSTUVWXYZ'),
    pick('23456789'),
    pick('!#%*+=?@'),
  ].join('');
}
