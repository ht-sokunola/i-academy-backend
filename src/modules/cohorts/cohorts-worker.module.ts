import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { COHORTS_QUEUE } from '../../core/queue/queue.constants';
import { CohortsModule } from './cohorts.module';
import { CohortsProcessor } from './cohorts.processor';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [CohortsModule, BullModule.registerQueue({ name: COHORTS_QUEUE })],
  providers: [CohortsProcessor],
})
export class CohortsWorkerModule {}
