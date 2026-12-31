import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { MeetingMailer } from './meeting-mailer.service';
import { MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';
import { MeetingProviderFactory } from './providers/meeting-provider.factory';

@Module({
  imports: [EmailModule],
  controllers: [MeetingsController],
  providers: [MeetingsService, MeetingProviderFactory, MeetingMailer],
})
export class MeetingsModule {}
