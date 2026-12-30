import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, TimeoutError, catchError, throwError, timeout } from 'rxjs';
import { TIMEOUT_KEY } from '../decorators/timeout.decorator';
import { DomainError } from '../errors/domain.error';
import { ErrorCode } from '../errors/error-codes';

const DEFAULT_TIMEOUT_MS = 10_000;

@Injectable()
export class TimeoutInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ms = this.reflector.get<number>(TIMEOUT_KEY, context.getHandler()) ?? DEFAULT_TIMEOUT_MS;
    return next.handle().pipe(
      timeout(ms),
      catchError((err: unknown) =>
        throwError(() =>
          err instanceof TimeoutError
            ? new DomainError(
                ErrorCode.SERVICE_UNAVAILABLE,
                'The request took too long. Please try again.',
                HttpStatus.SERVICE_UNAVAILABLE,
              )
            : err,
        ),
      ),
    );
  }
}
