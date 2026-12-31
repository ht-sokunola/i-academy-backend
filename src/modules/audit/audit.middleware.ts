import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaService } from '../../core/prisma/prisma.service';

/** Reads are not audited: only changes, plus sign-in and sign-out (which are POSTs). */
const AUDITED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Where a handler leaves the note that makes its read an audited one. */
const AUDIT_NOTE = 'auditNote';
const MAX_PATH = 500;
const MAX_VALUE = 100;

type AuditNote = Record<string, string | number | boolean | undefined>;

/**
 * Marks this request as one to audit even though it is a read: a bulk export of personal data,
 * say. The note is what was asked for and how much went out (filters, row count), never the
 * rows themselves. It is stored after the path, as a query string, in the same `audit_logs` row
 * every change gets.
 */
export function auditRead(res: Response, note: AuditNote): void {
  res.locals[AUDIT_NOTE] = note;
}

const noteOf = (res: Response): string | null => {
  const note = res.locals[AUDIT_NOTE] as AuditNote | undefined;
  if (!note) return null;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(note)) {
    if (value !== undefined) query.set(key, String(value).slice(0, MAX_VALUE));
  }
  return query.toString();
};

/**
 * Writes one `audit_logs` row per state-changing request once the response has gone out: who,
 * what route, the outcome and how long it took. Never the request or response body. A read is
 * audited only when its handler asked for it with `auditRead`.
 */
@Injectable()
export class AuditMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuditMiddleware.name);

  constructor(private readonly prisma: PrismaService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const startedAt = Date.now();
    res.on('finish', () => {
      const note = noteOf(res);
      if (!AUDITED_METHODS.has(req.method) && note === null) return;
      const path = req.originalUrl.split('?')[0];
      const user = (req as Request & { user?: AuthenticatedUser }).user;
      this.prisma.auditLog
        .create({
          data: {
            userId: user?.id ?? null,
            userEmail: user?.email ?? null,
            userRole: user?.role ?? null,
            method: req.method,
            path: (note ? `${path}?${note}` : path).slice(0, MAX_PATH),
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
