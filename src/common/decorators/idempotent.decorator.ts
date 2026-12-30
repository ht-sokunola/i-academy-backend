import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'idempotent';
/** Accept an `Idempotency-Key` header and replay the first successful response for 24 h. */
export const Idempotent = (): MethodDecorator => SetMetadata(IDEMPOTENT_KEY, true);
