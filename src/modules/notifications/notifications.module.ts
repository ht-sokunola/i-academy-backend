import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { MeetingReminders } from './meeting-reminders.service';
import { NotificationPolicy } from './notification-policy.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { StudentAssessmentNotices } from './student-assessment-notices.service';

/**
 * The portal inbox, each person's preferences, the one rule that reads them
 * (`NotificationPolicy`) and the emails the worker sends on a timer.
 */
@Module({
  imports: [EmailModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationPolicy, MeetingReminders, StudentAssessmentNotices],
  exports: [NotificationPolicy, MeetingReminders, StudentAssessmentNotices],
})
export class NotificationsModule {}
