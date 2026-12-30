import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { DomainError, FieldError } from '../errors/domain.error';
import { ErrorCode } from '../errors/error-codes';

function flatten(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) => ({ field, message }));
    return [...own.slice(0, 1), ...flatten(error.children ?? [], field)];
  });
}

/**
 * Global validation: strips and rejects unknown properties, transforms primitives, and reports
 * failures as `400 VALIDATION_FAILED` with per-field `details` so the frontend can call
 * `setError(field, …)`.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    stopAtFirstError: false,
    exceptionFactory: (errors) => {
      const details = flatten(errors);
      const first = details[0];
      return new DomainError(
        ErrorCode.VALIDATION_FAILED,
        first?.message ?? 'Some details are missing or invalid.',
        HttpStatus.BAD_REQUEST,
        first?.field,
        details,
      );
    },
  });
}
