import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);
  // Graceful shutdown: BullMQ workers finish in-flight jobs before the process exits.
  app.enableShutdownHooks();
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
    process.exit(1);
  });
  await app.init();
  logger.log(
    'Worker started (email, assessment generation and expiry, entry tests, application deadlines, assessment notices, meeting reminders)',
  );
}

void bootstrap();
