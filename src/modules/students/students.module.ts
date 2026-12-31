import { Module } from '@nestjs/common';
import { MeetingsModule } from '../meetings/meetings.module';
import { AtRiskService } from './at-risk.service';
import { StudentAccess } from './student-access.service';
import { StudentRecordsService } from './student-records.service';
import { StudentSummaryService } from './student-summary.service';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';

@Module({
  imports: [MeetingsModule],
  controllers: [StudentsController],
  providers: [
    StudentSummaryService,
    StudentAccess,
    AtRiskService,
    StudentsService,
    StudentRecordsService,
  ],
  exports: [StudentSummaryService, StudentAccess, AtRiskService],
})
export class StudentsModule {}
