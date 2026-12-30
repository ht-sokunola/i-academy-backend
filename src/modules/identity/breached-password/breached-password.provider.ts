import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SecurityConfig } from '../../../config';
import { BREACHED_PASSWORD_CHECKER } from './breached-password.checker';
import { HibpPasswordChecker } from './hibp.checker';
import { NoopBreachedPasswordChecker } from './noop.checker';

export const breachedPasswordProvider: Provider = {
  provide: BREACHED_PASSWORD_CHECKER,
  inject: [ConfigService],
  useFactory: (config: ConfigService) => {
    const security = config.getOrThrow<SecurityConfig>('security');
    return security.passwordBreachCheck === 'hibp'
      ? new HibpPasswordChecker({
          baseUrl: security.hibpApiUrl,
          timeoutMs: security.hibpTimeoutMs,
          threshold: 1,
        })
      : new NoopBreachedPasswordChecker();
  },
};
