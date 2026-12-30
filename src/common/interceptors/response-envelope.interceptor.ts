import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, Observable } from 'rxjs';
import { RAW_RESPONSE_KEY } from '../decorators/raw-response.decorator';

/**
 * Wraps every successful JSON response as `{ success: true, data }`, the shape the portal
 * frontend already reads. A handler that returns `{ data, pagination }` (see `paged`) keeps
 * `pagination` (and any extra keys) beside `data`. Health checks, JWKS and file downloads opt out with `@RawResponse()`.
 */
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const raw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (raw) return next.handle();
    return next.handle().pipe(
      map((body: unknown) => {
        if (body === undefined) return undefined;
        if (isPaged(body)) {
          return { success: true, data: body.data, pagination: body.pagination, ...body.extra };
        }
        return { success: true, data: body };
      }),
    );
  }
}

const PAGED = Symbol('paged');

interface Paged {
  [PAGED]: true;
  data: unknown;
  pagination: unknown;
  extra?: object;
}

function isPaged(value: unknown): value is Paged {
  return typeof value === 'object' && value !== null && PAGED in value;
}

/**
 * Mark a list result so the envelope puts `pagination` beside `data`. `extra` adds further
 * top-level keys the portal expects on some lists, such as `counts`.
 */
export function paged<T, P extends object, E extends object = object>(
  data: T[],
  pagination: P,
  extra?: E,
): { data: T[]; pagination: P } & E {
  return { [PAGED]: true, data, pagination, extra } as unknown as { data: T[]; pagination: P } & E;
}
