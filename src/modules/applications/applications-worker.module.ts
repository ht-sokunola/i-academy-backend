import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { APPLICATIONS_QUEUE } from '../../core/queue/queue.constants';
import { ApplicationsModule } from './applications.module';
import { ApplicationsProcessor } from './applications.processor';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [ApplicationsModule, BullModule.registerQueue({ name: APPLICATIONS_QUEUE })],
  providers: [ApplicationsProcessor],
})
export class ApplicationsWorkerModule {}
