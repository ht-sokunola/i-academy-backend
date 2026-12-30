import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LoggerModule } from 'nestjs-pino';
import type { AppConfig } from '../../config';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';

type Req = IncomingMessage & { id?: string; user?: AuthenticatedUser; originalUrl?: string };

/** Query values can hold phone numbers or emails (searches), so only their keys are logged. */
function safeUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  const [path, query] = url.split('?');
  if (!query) return path;
  const keys = query
    .split('&')
    .map((pair) => pair.split('=')[0])
    .filter(Boolean);
  return `${path}?${keys.map((k) => `${k}=…`).join('&')}`;
}

/**
 * Structured JSON logs. Every line carries `requestId`; credentials and
 * PII are redacted.
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const app = config.getOrThrow<AppConfig>('app');
        return {
          pinoHttp: {
            level: app.logLevel,
            genReqId: (req: IncomingMessage) => (req as Req).id ?? 'unknown',
            customProps: (req: IncomingMessage) => {
              const user = (req as Req).user;
              return { requestId: (req as Req).id, userId: user?.id, role: user?.role };
            },
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: safeUrl(req.url),
              }),
              res: (res: ServerResponse & { statusCode: number }) => ({
                statusCode: res.statusCode,
              }),
            },
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'res.headers["set-cookie"]',
                '*.email',
                '*.phone',
                '*.phoneE164',
                '*.password',
                '*.token',
                '*.refreshToken',
                '*.accessToken',
                '*.toEmail',
              ],
              censor: '[redacted]',
            },
            autoLogging: {
              ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/health'),
            },
            transport:
              app.env === 'development'
                ? { target: 'pino/file', options: { destination: 1 } }
                : undefined,
          },
        };
      },
    }),
  ],
})
export class AppLoggerModule {}
