import { Module } from '@nestjs/common';
import { AssessmentsModule } from '../assessments/assessments.module';
import { EmailModule } from '../email/email.module';
import { IdentityModule } from '../identity/identity.module';
import { MeetingsModule } from '../meetings/meetings.module';
import { AtRiskService } from './at-risk.service';
import { StudentAccess } from './student-access.service';
import { StudentMailer } from './student-mailer.service';
import { StudentRecordsService } from './student-records.service';
import { StudentSummaryService } from './student-summary.service';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';

@Module({
  imports: [MeetingsModule, AssessmentsModule, EmailModule, IdentityModule],
  controllers: [StudentsController],
  providers: [
    StudentSummaryService,
    StudentAccess,
    AtRiskService,
    StudentsService,
    StudentMailer,
    StudentRecordsService,
  ],
  exports: [StudentSummaryService, StudentAccess, AtRiskService],
})
export class StudentsModule {}
