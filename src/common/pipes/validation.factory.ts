import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { DomainError, FieldError } from '../errors/domain.error';
import { ErrorCode } from '../errors/error-codes';

/** "maxStudents" → "Max students", "available_from" → "Available from", "cohortId" → "Cohort". */
function labelOf(property: string): string {
  const words = property
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/ ids?$/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What class-validator says by default, and what a person filling in a form should read. */
const PLAIN_WORDS: readonly [RegExp, string][] = [
  [/^must be longer than or equal to (\d+) characters$/, 'must be at least $1 characters.'],
  [/^must be shorter than or equal to (\d+) characters$/, 'must be $1 characters or fewer.'],
  [/^must not be less than (\S+)$/, 'must be $1 or more.'],
  [/^must not be greater than (\S+)$/, 'must be $1 or less.'],
  [/^must be an email$/, 'must be a valid email address.'],
  [/^must be a UUID$/, 'must be chosen from the list.'],
  [/^must be one of the following values: .*$/, 'must be one of the options offered.'],
  [/^must be (a Date instance|a valid ISO 8601 date string)$/, 'must be a valid date.'],
  [/^must be an integer number$/, 'must be a whole number.'],
  [/^must be a number conforming to the specified constraints$/, 'must be a number.'],
  [/^must be a string$/, 'must be filled in.'],
];

/** Rewords a default message, which starts with the property's name. Written ones are kept. */
export function inPlainWords(property: string, message: string): string {
  const subject = [property, `each value in ${property}`].find((start) =>
    message.startsWith(`${start} `),
  );
  if (!subject) return message;
  const rest = message.slice(subject.length + 1);
  const known = PLAIN_WORDS.find(([pattern]) => pattern.test(rest));
  if (!known) return message;
  const label = labelOf(property);
  return `${subject === property ? label : `${label}: each one`} ${rest.replace(known[0], known[1])}`;
}

function flatten(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) => ({
      field,
      message: inPlainWords(error.property, message),
    }));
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
