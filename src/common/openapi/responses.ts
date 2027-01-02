import { applyDecorators, type Type } from '@nestjs/common';
import { ApiExtension, ApiExtraModels, ApiOkResponse, type OpenAPIObject } from '@nestjs/swagger';
import { PaginationDto } from '../dto/pagination.dto';

/** Notes the decorators leave for `describeEnvelope`, which takes them out again. */
export const RAW_NOTE = 'x-raw';
const PAGED_NOTE = 'x-paged';

interface Page<T> {
  data: T[];
  pagination: PaginationDto;
}

/** Refused by the compiler when the handler does not return this page. */
type PagedHandler<T, E> = (
  target: object,
  key: string,
  descriptor: { value?: (...args: never[]) => Promise<Page<T> & E> },
) => void;

/** For a handler that returns `paged(...)`: `extras` describes the keys beside `pagination`. */
export function ApiPagedResponse<T, E extends object = object>(
  item: Type<T>,
  extras?: Type<E>,
): PagedHandler<T, E> {
  return applyDecorators(
    ApiExtraModels(PaginationDto, ...(extras ? [extras] : [])),
    ApiOkResponse({ type: [item] }),
    ApiExtension(PAGED_NOTE, extras?.name ?? true),
  );
}

/** For a handler that returns null, as the deletions do. */
export const ApiNullResponse = (description: string) =>
  ApiOkResponse({ description, schema: { type: 'object', nullable: true, enum: [null] } });

type Schema = Exclude<
  NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string],
  { $ref: string }
>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** Every operation of the document with its address, such as `GET /api/v1/tracks/{id}`. */
export function operationsOf(doc: OpenAPIObject) {
  return Object.entries(doc.paths).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      return operation ? [{ name: `${method.toUpperCase()} ${path}`, operation }] : [];
    }),
  );
}

/**
 * Describes what `ResponseEnvelopeInterceptor` does to every JSON answer. Decorators name the
 * `data` only, so this is the one place that knows the envelope, as the interceptor is.
 */
export function describeEnvelope(doc: OpenAPIObject): OpenAPIObject {
  for (const { operation } of operationsOf(doc)) {
    const notes = operation as unknown as Record<string, unknown>;
    const { [RAW_NOTE]: raw, [PAGED_NOTE]: page } = notes;
    delete notes[RAW_NOTE];
    delete notes[PAGED_NOTE];
    if (raw) continue;
    for (const [status, response] of Object.entries(operation.responses)) {
      if (!status.startsWith('2') || !response || !('content' in response)) continue;
      const json = response.content?.['application/json'];
      if (!json?.schema) continue;
      const beside: Schema = {};
      if (page) {
        beside.properties = { pagination: { $ref: '#/components/schemas/PaginationDto' } };
        beside.required = ['pagination'];
        const extras = typeof page === 'string' && doc.components?.schemas?.[page];
        if (extras && 'properties' in extras) {
          Object.assign(beside.properties, extras.properties);
          beside.required.push(...(extras.required ?? []));
        }
      }
      json.schema = {
        type: 'object',
        properties: {
          success: { type: 'boolean', enum: [true] },
          data: json.schema,
          ...beside.properties,
        },
        required: ['success', 'data', ...(beside.required ?? [])],
      };
    }
  }
  return doc;
}
