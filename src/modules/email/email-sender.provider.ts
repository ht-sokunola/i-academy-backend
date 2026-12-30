import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EmailConfig } from '../../config';
import { EMAIL_SENDER } from './email.types';
import { LogEmailSender } from './senders/log-email.sender';
import { MemoryEmailSender } from './senders/memory-email.sender';
import { SmtpEmailSender } from './senders/smtp-email.sender';

export const emailSenderProvider: Provider = {
  provide: EMAIL_SENDER,
  inject: [ConfigService],
  useFactory: (config: ConfigService) => {
    const email = config.getOrThrow<EmailConfig>('email');
    switch (email.transport) {
      case 'smtp':
        return new SmtpEmailSender(email.smtpUrl);
      case 'memory':
        return new MemoryEmailSender();
      default:
        return new LogEmailSender();
    }
  },
};
