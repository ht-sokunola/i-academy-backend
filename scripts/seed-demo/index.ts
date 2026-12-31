/**
 * Demo data for a local database, so every screen has something to show.
 *
 *   SEED_DEMO=true pnpm seed:demo            create what is missing (safe to run again)
 *   SEED_DEMO=true pnpm seed:demo --remove   take the demo data out again
 *
 * Refuses to run when NODE_ENV=production or without SEED_DEMO=true. See the README.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client';
import { PasswordHasher } from '../../src/modules/identity/password-hasher.service';
import { ALL_DEMO_EMAILS, COHORTS, TRACKS } from './data';
import { assertMayRun, assertUsablePassword, generatePassword, SeedRefusedError } from './guard';
import { DemoRemovalBlockedError, removeDemo } from './remove';
import { seedDemo } from './seed';

const USAGE = `Usage: SEED_DEMO=true pnpm seed:demo [--remove]

  (no flag)   Create the demo data that is missing. Running it again changes nothing.
  --remove    Delete the demo accounts, cohorts and tracks and what belongs to them.

Settings: SEED_DEMO=true (required), SEED_DEMO_PASSWORD (optional; a random password is
generated and printed once when it is not set), DATABASE_URL.`;

const table = (counts: Record<string, number>): string =>
  Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `  ${name.padEnd(26)} ${count}`)
    .join('\n') || '  (nothing)';

async function main(): Promise<void> {
  const flags = process.argv.slice(2);
  if (flags.includes('--help') || flags.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const unknown = flags.filter((flag) => flag !== '--remove');
  if (unknown.length) throw new SeedRefusedError(`Unknown option ${unknown.join(', ')}.\n${USAGE}`);
  const remove = flags.includes('--remove');

  const target = assertMayRun(process.env);
  const fromEnv = process.env.SEED_DEMO_PASSWORD?.trim();
  if (fromEnv && !remove) assertUsablePassword(fromEnv);

  console.log(
    `${remove ? 'Removing demo data from' : 'Seeding demo data into'} database ` +
      `"${target.database}" on ${target.host}:${target.port}`,
  );

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      max: 2,
      // The same session zone as the API, so stored instants mean the same thing.
      options: '-c timezone=UTC',
      connectionTimeoutMillis: 5_000,
    }),
  });
  try {
    if (remove) {
      const { removed } = await removeDemo(prisma);
      console.log(`\nRemoved (rows by table):\n${table(removed)}`);
      console.log(
        `\nLooked for ${ALL_DEMO_EMAILS.length} demo accounts, ${COHORTS.length} cohorts and ` +
          `${TRACKS.length} tracks. Nothing else was touched.`,
      );
      return;
    }

    const password = { generated: '' };
    const result = await seedDemo(prisma, {
      passwordHash: () => {
        if (!fromEnv) password.generated = generatePassword();
        return new PasswordHasher().hash(fromEnv || password.generated);
      },
    });

    console.log(`\nCreated (rows by table):\n${table(result.created)}`);
    console.log(`\nAlready there:\n${table(result.found)}`);
    console.log(
      result.superAdmin === 'left-alone'
        ? '\nSuper admin: one already exists and was left alone.'
        : `\nSuper admin: demo account ${result.superAdmin}.`,
    );
    console.log('\nDemo accounts that can sign in:');
    const staff = result.accounts.filter((account) => account.role !== 'STUDENT');
    for (const account of staff) console.log(`  ${account.role.padEnd(12)} ${account.email}`);
    const students = result.accounts.filter((account) => account.role === 'STUDENT');
    console.log(
      `  ${'STUDENT'.padEnd(12)} ${students[0].email} (enrolled), and ` +
        `${students[1].email} to ${students[students.length - 1].email}`,
    );

    if (result.accountsCreated === 0) {
      console.log('\nNo account was created, so no password was set or changed.');
    } else if (password.generated) {
      console.log(
        `\nPassword for the ${result.accountsCreated} account(s) created by this run ` +
          '(shown once, not stored anywhere):',
      );
      console.log(`  ${password.generated}`);
      console.log('Set SEED_DEMO_PASSWORD before running to choose it yourself.');
    } else {
      console.log(
        `\nThe ${result.accountsCreated} account(s) created by this run use SEED_DEMO_PASSWORD.`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  if (error instanceof SeedRefusedError || error instanceof DemoRemovalBlockedError) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});
