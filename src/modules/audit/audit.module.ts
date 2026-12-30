import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AuditLogsController } from './audit-logs.controller';
import { AuditMiddleware } from './audit.middleware';

@Module({ controllers: [AuditLogsController], providers: [AuditMiddleware] })
export class AuditModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AuditMiddleware).forRoutes('*path');
  }
}
