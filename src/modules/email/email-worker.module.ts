import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MAINTENANCE_QUEUE } from '../../core/queue/queue.constants';
import { EmailDispatchService } from './email-dispatch.service';
import { EmailRenderer } from './email-renderer.service';
import { emailSenderProvider } from './email-sender.provider';
import { EmailDispatchProcessor } from './email-worker.processor';
import { EmailModule } from './email.module';
import { OutboxSweeper } from './outbox-sweeper.service';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [EmailModule, BullModule.registerQueue({ name: MAINTENANCE_QUEUE })],
  providers: [
    EmailRenderer,
    EmailDispatchService,
    emailSenderProvider,
    EmailDispatchProcessor,
    OutboxSweeper,
  ],
  exports: [EmailDispatchService, OutboxSweeper],
})
export class EmailWorkerModule {}
