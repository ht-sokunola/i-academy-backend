import { Module } from '@nestjs/common';
import { MeetingsModule } from '../meetings/meetings.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [MeetingsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
