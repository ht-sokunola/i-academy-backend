import type { OpenAPIObject } from '@nestjs/swagger';
import { operationsOf } from './common/openapi/responses';
import { describeApi } from './openapi-document';

type Node = Record<string, unknown>;

/** Where a schema says "an object" and nothing about it, which tells a client nothing. */
function emptyObjects(node: unknown, path: string): string[] {
  if (Array.isArray(node)) return node.flatMap((item) => emptyObjects(item, path));
  if (typeof node !== 'object' || node === null) return [];
  const schema = node as Node;
  const empty =
    schema.type === 'object' &&
    !Object.keys(schema.properties ?? {}).length &&
    !['additionalProperties', 'enum', 'allOf', 'oneOf'].some((key) => key in schema);
  return [
    ...(empty ? [path] : []),
    ...Object.entries(schema).flatMap(([key, value]) => emptyObjects(value, `${path}.${key}`)),
  ];
}

describe('the OpenAPI description', () => {
  let doc: OpenAPIObject;
  beforeAll(async () => {
    doc = await describeApi();
  }, 60_000);

  it('says what every operation answers with', () => {
    const silent = operationsOf(doc).flatMap(({ name, operation }) =>
      Object.entries(operation.responses)
        .filter(([status]) => status.startsWith('2') && status !== '204')
        .filter(([, response]) => {
          const content = response && 'content' in response ? response.content : undefined;
          return !Object.values(content ?? {}).some((media) => media.schema);
        })
        .map(([status]) => `${name} ${status}`),
    );
    expect(silent).toEqual([]);
  });

  it('names the fields of every object, or says that any are allowed', () => {
    expect(emptyObjects(doc.components?.schemas, 'schemas')).toEqual([]);
    expect(emptyObjects(doc.paths, 'paths')).toEqual([]);
  });

  it('puts the envelope around the data, and pagination beside it on a list', () => {
    const answer = (path: string) => {
      const response = doc.paths[path].get?.responses['200'];
      return response && 'content' in response
        ? response.content?.['application/json'].schema
        : undefined;
    };
    expect(answer('/api/v1/tracks/{id}')).toMatchObject({
      required: ['success', 'data'],
      properties: { data: { $ref: '#/components/schemas/TrackDto' } },
    });
    expect(answer('/api/v1/students')).toMatchObject({
      required: ['success', 'data', 'pagination', 'stats', 'averages', 'atRisk'],
      properties: { data: { type: 'array' }, atRisk: { type: 'number' } },
    });
    expect(answer('/health/live')).toEqual({
      $ref: '#/components/schemas/LiveDto',
    });
  });
});
