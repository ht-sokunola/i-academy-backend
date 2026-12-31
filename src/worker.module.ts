import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { ApplicationsWorkerModule } from './modules/applications/applications-worker.module';
import { AssessmentsWorkerModule } from './modules/assessments/assessments-worker.module';
import { CohortsWorkerModule } from './modules/cohorts/cohorts-worker.module';
import { DocumentsWorkerModule } from './modules/documents/documents-worker.module';
import { EmailWorkerModule } from './modules/email/email-worker.module';
import { NotificationsWorkerModule } from './modules/notifications/notifications-worker.module';

/** Worker process root: queue consumers and schedulers only, no HTTP. */
@Module({
  imports: [
    CoreModule,
    EmailWorkerModule,
    AssessmentsWorkerModule,
    CohortsWorkerModule,
    ApplicationsWorkerModule,
    DocumentsWorkerModule,
    NotificationsWorkerModule,
  ],
})
export class WorkerModule {}
