import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import Redis from 'ioredis';
import { catchError, from, Observable, of, switchMap, tap, throwError } from 'rxjs';
import { REDIS } from '../../core/redis/redis.constants';
import { IDEMPOTENT_KEY } from '../decorators/idempotent.decorator';
import { DomainError } from '../errors/domain.error';
import { ErrorCode } from '../errors/error-codes';
import type { AuthenticatedUser } from '../types/authenticated-user';
import { sha256Hex } from '../utils/crypto.util';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const REPLAY_TTL_SECONDS = 24 * 3600;
const LOCK_TTL_SECONDS = 60;
const PENDING = '__pending__';

/**
 * `Idempotency-Key` support: the first successful response is stored in Redis and
 * replayed for the same key from the same caller; a concurrent duplicate gets `409 IDEMPOTENCY_IN_PROGRESS`.
 * Errors are not stored, so a corrected retry with the same key can still succeed.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.reflector.get<boolean>(IDEMPOTENT_KEY, context.getHandler())) return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers['idempotency-key'];
    if (header === undefined) return next.handle();
    if (typeof header !== 'string' || !KEY_PATTERN.test(header)) {
      return throwError(() =>
        DomainError.validation('Idempotency-Key', 'Use 8–128 letters, digits, "-" or "_".'),
      );
    }
    // The caller is part of the key, so nobody is handed the answer to someone else's request.
    // Without an account the address stands in. The path is the real one: two records on one
    // route are two requests.
    const user = (req as Request & { user?: AuthenticatedUser }).user;
    const caller = user ? `user:${user.id}` : `ip:${req.ip ?? ''}`;
    const path = req.originalUrl.split('?')[0];
    const key = `idem:${sha256Hex(JSON.stringify([caller, req.method, path, header]))}`;

    return from(this.redis.set(key, PENDING, 'EX', LOCK_TTL_SECONDS, 'NX')).pipe(
      switchMap((acquired) => {
        if (acquired === 'OK') {
          return next.handle().pipe(
            tap((body: unknown) => {
              void this.redis
                .set(key, JSON.stringify({ body }), 'EX', REPLAY_TTL_SECONDS)
                .catch((err: unknown) => this.logger.warn({ err }, 'Idempotency store failed'));
            }),
            catchError((err: unknown) => {
              void this.redis.del(key).catch(() => undefined);
              return throwError(() => err);
            }),
          );
        }
        return from(this.redis.get(key)).pipe(
          switchMap((stored) => {
            if (!stored || stored === PENDING) {
              return throwError(() =>
                DomainError.conflict(
                  ErrorCode.IDEMPOTENCY_IN_PROGRESS,
                  'This request is already being processed.',
                ),
              );
            }
            return of((JSON.parse(stored) as { body: unknown }).body);
          }),
        );
      }),
    );
  }
}
