import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ASSESSMENTS_QUEUE } from '../../core/queue/queue.constants';
import { AssessmentsModule } from './assessments.module';
import { AssessmentsProcessor } from './assessments.processor';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [AssessmentsModule, BullModule.registerQueue({ name: ASSESSMENTS_QUEUE })],
  providers: [AssessmentsProcessor],
})
export class AssessmentsWorkerModule {}
