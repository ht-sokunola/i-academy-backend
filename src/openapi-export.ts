/**
 * Writes openapi.json from the DTOs without connecting to any service.
 * Runs from `dist` because Nest DI needs the decorator metadata emitted by `tsc`.
 */
import { VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'node:fs';
import { applyDocGenerationEnv } from './config/doc-generation.env';

async function main(): Promise<void> {
  // Must run before AppModule is loaded: its config module validates the environment on import.
  applyDocGenerationEnv();
  const { AppModule } = await import('./app.module');
  const { API_PREFIX, buildOpenApi, UNPREFIXED_ROUTES } = await import('./bootstrap');
  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  app.setGlobalPrefix(API_PREFIX, { exclude: UNPREFIXED_ROUTES });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  const doc = buildOpenApi(app);
  writeFileSync('openapi.json', JSON.stringify(doc, null, 2));
  console.log(`openapi.json written (${Object.keys(doc.paths).length} paths)`);
  await app.close();
}

main().catch((err: unknown) => {
  console.error('OpenAPI export failed:', err);
  process.exit(1);
});
