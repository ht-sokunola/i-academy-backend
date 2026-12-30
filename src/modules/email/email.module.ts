import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { EMAIL_DISPATCH_QUEUE } from '../../core/queue/queue.constants';
import { EmailOutboxRepository } from './email-outbox.repository';
import { EmailOutbox } from './email-outbox.service';

/** Producer side, used by the api: write to the outbox, enqueue after commit. */
@Module({
  imports: [BullModule.registerQueue({ name: EMAIL_DISPATCH_QUEUE })],
  providers: [EmailOutbox, EmailOutboxRepository],
  exports: [EmailOutbox, EmailOutboxRepository],
})
export class EmailModule {}
