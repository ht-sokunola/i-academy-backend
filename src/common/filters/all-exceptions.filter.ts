import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Prisma } from '../../generated/prisma/client';
import { DomainError, ErrorBody } from '../errors/domain.error';
import { ErrorCode } from '../errors/error-codes';

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  400: ErrorCode.VALIDATION_FAILED,
  401: ErrorCode.UNAUTHENTICATED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.CONFLICT,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

const DEFAULT_MESSAGES: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.UNAUTHENTICATED]: 'Sign in to continue.',
  [ErrorCode.FORBIDDEN]: 'You do not have access to this.',
  [ErrorCode.NOT_FOUND]: 'Not found.',
  [ErrorCode.RATE_LIMITED]: 'Too many requests. Please wait a moment and try again.',
  [ErrorCode.INTERNAL]: 'Something went wrong on our side. Please try again.',
};

/** Nest turns a body parser `SyntaxError` into a 400 that carries the parser's own message. */
const PARSER_MESSAGE = /JSON|Unexpected (token|end|string|number)|URI malformed/;

/**
 * Single place that turns any thrown value into the uniform error envelope
 * `{ success: false, statusCode, code, message, field?, details?, requestId }`.
 * 5xx bodies never contain stack traces or SQL.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request & { id?: string }>();
    const { body, headers } = this.toBody(exception);
    body.requestId = typeof req.id === 'string' ? req.id : undefined;

    if (body.statusCode >= 500) {
      this.logger.error(
        {
          err: exception,
          requestId: body.requestId,
          route: req.route ? String((req.route as { path: string }).path) : undefined,
        },
        'Unhandled error',
      );
    }
    if (res.headersSent) return;
    if (headers) for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): { body: ErrorBody; headers?: Record<string, string> } {
    if (exception instanceof DomainError) {
      return {
        body: {
          success: false,
          statusCode: exception.getStatus(),
          code: exception.code,
          message: exception.message,
          ...(exception.field ? { field: exception.field } : {}),
          ...(exception.details ? { details: exception.details } : {}),
        },
        headers: exception.headers,
      };
    }
    if (exception instanceof ThrottlerException) {
      return {
        body: {
          success: false,
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: ErrorCode.RATE_LIMITED,
          message: DEFAULT_MESSAGES[ErrorCode.RATE_LIMITED] as string,
        },
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code =
        STATUS_CODES[status] ?? (status >= 500 ? ErrorCode.INTERNAL : ErrorCode.VALIDATION_FAILED);
      const response = exception.getResponse();
      const raw =
        typeof response === 'object' && response !== null && 'message' in response
          ? response.message
          : exception.message;
      const message =
        exception instanceof NotFoundException &&
        typeof raw === 'string' &&
        raw.startsWith('Cannot ')
          ? "This endpoint doesn't exist."
          : status === 400 && typeof raw === 'string' && PARSER_MESSAGE.test(raw)
            ? 'The request body is not valid JSON.'
            : status >= 500
              ? (DEFAULT_MESSAGES[ErrorCode.INTERNAL] as string)
              : typeof raw === 'string'
                ? raw
                : (DEFAULT_MESSAGES[code] ?? 'Request failed.');
      return { body: { success: false, statusCode: status, code, message } };
    }
    const parserError = this.bodyParserError(exception);
    if (parserError) return { body: parserError };
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return {
          body: {
            success: false,
            statusCode: 409,
            code: ErrorCode.CONFLICT,
            message: 'This record already exists.',
          },
        };
      }
      if (exception.code === 'P2025') {
        return {
          body: {
            success: false,
            statusCode: 404,
            code: ErrorCode.NOT_FOUND,
            message: 'Not found.',
          },
        };
      }
    }
    return {
      body: {
        success: false,
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        code: ErrorCode.INTERNAL,
        message: DEFAULT_MESSAGES[ErrorCode.INTERNAL] as string,
      },
    };
  }

  /** Errors raised by express body parsing before Nest sees the request (malformed / oversized JSON). */
  private bodyParserError(exception: unknown): ErrorBody | null {
    const e = exception as { type?: unknown; status?: unknown };
    if (typeof e?.type !== 'string' || typeof e.status !== 'number') return null;
    if (e.type === 'entity.too.large') {
      return {
        success: false,
        statusCode: 413,
        code: ErrorCode.PAYLOAD_TOO_LARGE,
        message: 'The request is too large.',
      };
    }
    if (e.status >= 400 && e.status < 500) {
      return {
        success: false,
        statusCode: 400,
        code: ErrorCode.VALIDATION_FAILED,
        message: 'The request body is not valid JSON.',
      };
    }
    return null;
  }
}
