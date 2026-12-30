import { execSync } from 'node:child_process';

/** Applies migrations to the test database once per run (migrations must apply cleanly). */
export default function globalSetup(): void {
  const url =
    process.env.TEST_DATABASE_URL ??
    'postgresql://iacademy:iacademy@localhost:5432/i_academy_test?schema=public';
  execSync('pnpm prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  });
}
