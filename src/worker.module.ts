import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { AssessmentsWorkerModule } from './modules/assessments/assessments-worker.module';
import { EmailWorkerModule } from './modules/email/email-worker.module';

/** Worker process root: queue consumers and schedulers only, no HTTP. */
@Module({
  imports: [CoreModule, EmailWorkerModule, AssessmentsWorkerModule],
})
export class WorkerModule {}
