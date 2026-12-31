import { Module } from '@nestjs/common';
import { MeetingsModule } from '../meetings/meetings.module';
import { StudentsModule } from '../students/students.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [MeetingsModule, StudentsModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
