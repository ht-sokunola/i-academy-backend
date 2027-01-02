import { VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { applyDocGenerationEnv } from './config/doc-generation.env';

/** The OpenAPI description, built without connecting to any service. */
export async function describeApi(): Promise<OpenAPIObject> {
  // Must run before AppModule is loaded: its config module validates the environment on import.
  applyDocGenerationEnv();
  const { AppModule } = await import('./app.module');
  const { API_PREFIX, buildOpenApi, UNPREFIXED_ROUTES } = await import('./bootstrap');
  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  app.setGlobalPrefix(API_PREFIX, { exclude: UNPREFIXED_ROUTES });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  const doc = buildOpenApi(app);
  await app.close();
  return doc;
}
