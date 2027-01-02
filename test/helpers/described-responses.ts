import type { INestApplication } from '@nestjs/common';
import Ajv, { type AnySchemaObject, type ValidateFunction } from 'ajv';
import type { NextFunction, Request, Response } from 'express';
import { buildOpenApi } from '../../src/bootstrap';
import { operationsOf } from '../../src/common/openapi/responses';

/**
 * Checks every successful answer the end-to-end tests get against the OpenAPI description, so
 * the two cannot drift apart. A difference fails the test that made the request.
 */
const differences = new Set<string>();

afterEach(() => {
  const found = [...differences];
  differences.clear();
  if (found.length) {
    throw new Error(`Not as the API description says:\n${found.join('\n')}`);
  }
});

/** OpenAPI 3.0 as JSON Schema: `nullable` spelt out, and no field the description leaves out. */
function strict(schema: AnySchemaObject): AnySchemaObject {
  const { nullable, ...rest } = schema;
  if (nullable) return { anyOf: [{ type: 'null' }, strict(rest)] };
  const out: AnySchemaObject = { ...rest };
  if (out.items) out.items = strict(out.items as AnySchemaObject);
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    if (out[key]) out[key] = (out[key] as AnySchemaObject[]).map(strict);
  }
  if (out.properties) out.properties = strictAll(out.properties as Schemas);
  // Beside `allOf` (a nullable reference) the fields are those of what it refers to.
  if (out.type === 'object' && !out.allOf) {
    const others = (out.additionalProperties ?? false) as boolean | AnySchemaObject;
    out.additionalProperties = typeof others === 'object' ? strict(others) : others;
  }
  return out;
}

type Schemas = Record<string, AnySchemaObject>;
const strictAll = (schemas: Schemas) =>
  Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, strict(schema)]));

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The check for each operation and status; null where the description promises no body. */
function validators(app: INestApplication) {
  const doc = buildOpenApi(app);
  const ajv = new Ajv({ strict: false, allErrors: true });
  ajv.addFormat('date-time', DATE_TIME).addFormat('uuid', UUID);
  const components = { schemas: strictAll(doc.components?.schemas ?? {}) };
  const checks = new Map<string, () => ValidateFunction | null>();
  for (const { name, operation } of operationsOf(doc)) {
    for (const [status, response] of Object.entries(operation.responses)) {
      const content = response && 'content' in response ? response.content : undefined;
      const schema = content?.['application/json']?.schema as AnySchemaObject | undefined;
      let compiled: ValidateFunction | undefined;
      // Compiled on first use: a suite calls a few routes, not all of them.
      checks.set(`${name} ${status}`, () =>
        schema ? (compiled ??= ajv.compile({ ...strict(schema), components })) : null,
      );
    }
  }
  return checks;
}

export function checkDescribedResponses(app: INestApplication): void {
  let checks: ReturnType<typeof validators> | undefined;
  app.use((req: Request, res: Response, next: NextFunction) => {
    const send = res.send.bind(res);
    res.send = (body?: unknown) => {
      const route = req.route as { path: string } | undefined;
      if (route && res.statusCode >= 200 && res.statusCode < 300) {
        checks ??= validators(app);
        const path = route.path.replace(/:(\w+)/g, '{$1}');
        const name = `${req.method} ${path} ${res.statusCode}`;
        for (const problem of problemsWith(checks.get(name), body)) {
          differences.add(`${name}: ${problem}`);
        }
      }
      return send(body);
    };
    next();
  });
}

function problemsWith(check: (() => ValidateFunction | null) | undefined, body: unknown) {
  if (!check) return ['this status is not described'];
  const validate = check();
  const empty = body === undefined || body === '';
  if (!validate) return empty ? [] : ['has a body that is not described'];
  if (empty) return ['is described with a body but has none'];
  if (validate(JSON.parse(body as string))) return [];
  return (validate.errors ?? []).map(
    ({ instancePath, message, params }) =>
      `${instancePath.replace(/\/\d+(?=\/|$)/g, '/*') || '/'} ${message} ${JSON.stringify(params)}`,
  );
}
