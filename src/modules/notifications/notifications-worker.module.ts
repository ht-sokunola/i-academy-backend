import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NOTICES_QUEUE } from '../../core/queue/queue.constants';
import { NoticesProcessor } from './notices.processor';
import { NotificationsModule } from './notifications.module';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [NotificationsModule, BullModule.registerQueue({ name: NOTICES_QUEUE })],
  providers: [NoticesProcessor],
})
export class NotificationsWorkerModule {}
