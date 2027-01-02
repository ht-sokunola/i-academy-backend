/**
 * Writes openapi.json from the DTOs without connecting to any service.
 * Runs from `dist` because Nest DI needs the decorator metadata emitted by `tsc`.
 */
import { writeFileSync } from 'node:fs';
import { describeApi } from './openapi-document';

describeApi()
  .then((doc) => {
    writeFileSync('openapi.json', JSON.stringify(doc, null, 2));
    console.log(`openapi.json written (${Object.keys(doc.paths).length} paths)`);
  })
  .catch((err: unknown) => {
    console.error('OpenAPI export failed:', err);
    process.exit(1);
  });
