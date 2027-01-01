/**
 * One-off command for a new installation: emails the first super admin a link to choose a
 * password. Run it on the server with the API's environment, after the migrations and with the
 * worker running. It never runs by itself, and never asks for, prints or accepts a password.
 *   node dist/first-super-admin.js --email=<address>
 */
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import type { AppConfig } from './config';

async function main(): Promise<void> {
  const users = await import('./modules/users/first-super-admin.service');
  let email: string;
  try {
    email = users.readEmailArgument(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
    return;
  }

  // Loaded here, not at the top: importing the module checks the environment.
  const { FirstSuperAdminModule } = await import('./modules/users/first-super-admin.module');
  const app = await NestFactory.createApplicationContext(FirstSuperAdminModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });
  app.enableShutdownHooks();
  try {
    const service = app.get(users.FirstSuperAdminService);
    await app.get(ClsService).run(async () => {
      const { outcome, emailId } = await service.prepare(email);
      console.log(`Super admin account ${outcome} for ${email}. Sending the link…`);
      const { sent, message } = await service.delivery(emailId);
      console.log(message);
      if (sent) {
        const { webBaseUrl } = app.get(ConfigService).getOrThrow<AppConfig>('app');
        console.log(`The link opens ${webBaseUrl} and works once. Use it to choose a password.`);
      } else process.exitCode = 1;
    });
  } catch (err) {
    if (!(err instanceof users.FirstSuperAdminRefusedError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  // A refused connection can have an empty message and only a code.
  const reason =
    err instanceof Error
      ? err.message || (err as NodeJS.ErrnoException).code || err.name
      : String(err);
  console.error(`Could not finish: ${reason}`);
  console.error('Check the environment variables, then run this again.');
  // Not exitCode: a Redis client that is still reconnecting would keep the process alive.
  process.exit(1);
});
