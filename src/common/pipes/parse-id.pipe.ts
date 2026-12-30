import { ParseUUIDPipe } from '@nestjs/common';
import { DomainError } from '../errors/domain.error';

/** `@Param('id', ParseId)`: a malformed id is a 400 in the usual envelope, never a database error. */
export const ParseId = new ParseUUIDPipe({
  exceptionFactory: () => DomainError.validation('id', 'That id is not valid.'),
});
