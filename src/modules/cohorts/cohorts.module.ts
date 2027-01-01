import { Module } from '@nestjs/common';
import { AssessmentsModule } from '../assessments/assessments.module';
import { StudentsModule } from '../students/students.module';
import { CohortsController } from './cohorts.controller';
import { CohortsService } from './cohorts.service';
import { SyllabusProgressService } from './syllabus-progress.service';

@Module({
  imports: [AssessmentsModule, StudentsModule],
  controllers: [CohortsController],
  providers: [CohortsService, SyllabusProgressService],
  exports: [CohortsService],
})
export class CohortsModule {}
