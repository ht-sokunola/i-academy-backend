import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Role } from '../../generated/prisma/enums';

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

/** Where a sign-in handler leaves the account the request was for. */
const AUDIT_ACTOR = 'auditActor';

/** The account behind a request that carries no access token: a sign-in or a token refresh. */
export interface AuditActor {
  id: string;
  email: string;
  role: Role;
}

/**
 * Names the account a sign-in request was for, so its `audit_logs` row has a person on it.
 * Such requests arrive with no access token, and without this every sign-in is anonymous.
 *
 * Call it only with an account that exists. On a refused sign-in the row then says whose
 * account was tried and the status says it failed; an attempt on an address with no account
 * stays anonymous, so the log never records a mistyped or guessed address. Never pass the
 * password, a token or the address as typed.
 */
export function auditActor(res: Response, actor: AuditActor): void {
  res.locals[AUDIT_ACTOR] = { id: actor.id, email: actor.email, role: actor.role };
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
 * audited only when its handler asked for it with `auditRead`. A sign-in has no signed-in
 * caller, so its handler names the account with `auditActor`.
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
      // The signed-in caller; failing that, the account a sign-in handler named.
      const user: AuditActor | undefined =
        (req as Request & { user?: AuthenticatedUser }).user ??
        (res.locals[AUDIT_ACTOR] as AuditActor | undefined);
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
