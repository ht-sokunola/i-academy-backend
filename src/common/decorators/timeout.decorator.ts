import { SetMetadata } from '@nestjs/common';

export const TIMEOUT_KEY = 'requestTimeoutMs';
export const RequestTimeout = (ms: number): MethodDecorator => SetMetadata(TIMEOUT_KEY, ms);
