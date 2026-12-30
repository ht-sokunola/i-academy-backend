import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaService } from '../../core/prisma/prisma.service';

/** Reads are not audited: only changes, plus sign-in and sign-out (which are POSTs). */
const AUDITED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Writes one `audit_logs` row per state-changing request once the response has gone out: who,
 * what route, the outcome and how long it took. Never the request or response body.
 */
@Injectable()
export class AuditMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuditMiddleware.name);

  constructor(private readonly prisma: PrismaService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (!AUDITED_METHODS.has(req.method)) return next();
    const startedAt = Date.now();
    res.on('finish', () => {
      const user = (req as Request & { user?: AuthenticatedUser }).user;
      this.prisma.auditLog
        .create({
          data: {
            userId: user?.id ?? null,
            userEmail: user?.email ?? null,
            userRole: user?.role ?? null,
            method: req.method,
            path: req.originalUrl.split('?')[0].slice(0, 500),
            statusCode: res.statusCode,
            duration: Date.now() - startedAt,
            ipAddress: req.ip ?? null,
            userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
          },
        })
        .catch((err: unknown) => this.logger.error({ err }, 'Failed to write audit log'));
    });
    next();
  }
}
