import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes';

export interface FieldError {
  field: string;
  message: string;
}

export interface ErrorBody {
  /** Always false; lets clients written for the old API tell a failure from a `{ success, data }` body. */
  success: false;
  statusCode: number;
  code: ErrorCode;
  message: string;
  field?: string;
  details?: FieldError[];
  requestId?: string;
}

/**
 * Business-rule failure thrown by services and rendered by the global filter in the uniform
 * error envelope. `field` lets the frontend highlight the input.
 */
export class DomainError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    readonly field?: string,
    readonly details?: FieldError[],
    readonly headers?: Record<string, string>,
  ) {
    super({ code, message, field, details }, status);
  }

  static validation(field: string, message: string): DomainError {
    return new DomainError(ErrorCode.VALIDATION_FAILED, message, HttpStatus.BAD_REQUEST, field, [
      { field, message },
    ]);
  }

  static notFound(message = 'Not found.'): DomainError {
    return new DomainError(ErrorCode.NOT_FOUND, message, HttpStatus.NOT_FOUND);
  }

  static forbidden(message = 'You do not have access to this.'): DomainError {
    return new DomainError(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }

  static unauthenticated(
    message = 'Sign in to continue.',
    code = ErrorCode.UNAUTHENTICATED,
  ): DomainError {
    return new DomainError(code, message, HttpStatus.UNAUTHORIZED);
  }

  static unprocessable(code: ErrorCode, message: string, field?: string): DomainError {
    return new DomainError(code, message, HttpStatus.UNPROCESSABLE_ENTITY, field);
  }

  static badRequest(code: ErrorCode, message: string, field?: string): DomainError {
    return new DomainError(code, message, HttpStatus.BAD_REQUEST, field);
  }

  static conflict(code: ErrorCode, message: string, field?: string): DomainError {
    return new DomainError(code, message, HttpStatus.CONFLICT, field);
  }

  static tooMany(code: ErrorCode, message: string, retryAfterSeconds?: number): DomainError {
    return new DomainError(
      code,
      message,
      HttpStatus.TOO_MANY_REQUESTS,
      undefined,
      undefined,
      retryAfterSeconds ? { 'Retry-After': String(retryAfterSeconds) } : undefined,
    );
  }
}
