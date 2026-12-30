import { Module } from '@nestjs/common';
import { AssessmentsModule } from '../assessments/assessments.module';
import { EmailModule } from '../email/email.module';
import { IdentityModule } from '../identity/identity.module';
import { ApplicantFlowService } from './applicant-flow.service';
import { ApplicationMailer } from './application-mailer.service';
import { ApplicationStore } from './application-store.service';
import { ApplicationsController } from './applications.controller';
import { ApplicationsService } from './applications.service';
import { AssessmentNoticesService } from './assessment-notices.service';

@Module({
  imports: [AssessmentsModule, EmailModule, IdentityModule],
  controllers: [ApplicationsController],
  providers: [
    ApplicationStore,
    ApplicationMailer,
    ApplicationsService,
    ApplicantFlowService,
    AssessmentNoticesService,
  ],
  exports: [ApplicationStore, AssessmentNoticesService],
})
export class ApplicationsModule {}
