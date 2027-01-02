import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import { RAW_NOTE } from '../openapi/responses';

export const RAW_RESPONSE_KEY = 'rawResponse';
/** Send the handler's return value as is, without the `{ success, data }` envelope (files, JWKS). */
export const RawResponse = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(RAW_RESPONSE_KEY, true), ApiExtension(RAW_NOTE, true));
