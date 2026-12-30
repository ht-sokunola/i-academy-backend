import { Module } from '@nestjs/common';
import { StudentAccess } from './student-access.service';
import { StudentRecordsService } from './student-records.service';
import { StudentSummaryService } from './student-summary.service';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';

@Module({
  controllers: [StudentsController],
  providers: [StudentSummaryService, StudentAccess, StudentsService, StudentRecordsService],
  exports: [StudentSummaryService, StudentAccess],
})
export class StudentsModule {}
