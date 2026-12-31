import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MeetingAttendance } from './meeting-attendance.service';
import { MeetingMailer } from './meeting-mailer.service';
import { MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';
import { MeetingProviderFactory } from './providers/meeting-provider.factory';

@Module({
  imports: [EmailModule, NotificationsModule],
  controllers: [MeetingsController],
  providers: [MeetingsService, MeetingProviderFactory, MeetingMailer, MeetingAttendance],
  exports: [MeetingAttendance],
})
export class MeetingsModule {}
