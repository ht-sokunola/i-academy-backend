import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { json } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { describeEnvelope } from './common/openapi/responses';
import type { AppConfig } from './config';
import { requestIdMiddleware } from './core/context/request-id.middleware';
import { DiskObjectStorage, LOCAL_FILES_PATH } from './core/storage/disk-object-storage';
import { ObjectStorage } from './core/storage/object-storage';

export const API_PREFIX = 'api';
export const UNPREFIXED_ROUTES = ['health/live', 'health/ready', '.well-known/jwks.json'];

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('i-Academy Portal API')
    .setDescription(
      'Applications, onboarding, cohorts, tracks, students, tutors and back office for the ' +
        'i-Academy Portal. Success: { success: true, data }. Errors use one envelope: ' +
        '{ success: false, statusCode, code, message, field?, details?, requestId }.',
    )
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  return describeEnvelope(SwaggerModule.createDocument(app, config));
}

/** Shared by `main.ts` and the e2e tests so both run the exact same HTTP pipeline. */
/** Routes that accept a base64 file in the JSON body. */
const UPLOAD_ROUTES = [
  /^\/api\/v1\/users\/[^/]+\/avatar$/,
  /^\/api\/v1\/applications\/upload-file$/,
  /^\/api\/v1\/applications\/[^/]+\/(onboarding\/)?documents$/,
  /^\/api\/v1\/(students|tutors)\/[^/]+\/(documents|id-card)$/,
  /^\/api\/v1\/resources\/upload$/,
];
/** One 5 MB file as base64 (4 characters per 3 bytes) plus the other fields. */
const UPLOAD_BODY_LIMIT = '7mb';

export function configureApp(app: NestExpressApplication): void {
  const config = app.get(ConfigService).getOrThrow<AppConfig>('app');
  app.useLogger(app.get(Logger));
  app.use(requestIdMiddleware);
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(helmet());
  // Browsers only accept responses for origins listed in CORS_ORIGINS (comma-separated, exact
  // scheme + host + port). Logged at boot, because a missing origin otherwise shows up only as a
  // browser "CORS error" on endpoints the frontend calls from the client side.
  app
    .get(Logger)
    .log(
      config.corsOrigins.length
        ? `CORS allowed origins: ${config.corsOrigins.join(', ')}`
        : 'CORS disabled: CORS_ORIGINS is empty, so browsers can call no endpoint cross-origin',
    );
  app.enableCors({
    // Only the listed frontends get CORS headers; every other origin is refused by the browser.
    origin: config.corsOrigins.length ? config.corsOrigins : false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // No `allowedHeaders`: the preflight allows the headers the browser asks for, so a frontend's
    // shared fetch client (tracing headers such as `sentry-trace`/`baggage`, `Cache-Control`) works.
    // Safe because only the listed origins get an answer at all.
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'Content-Disposition', 'ETag'],
    // Lets a frontend fetch with `credentials: 'include'`. The API reads no cookies (auth is
    // the Authorization header), so credentialed requests carry no ambient authority here.
    credentials: true,
    maxAge: 600,
  });
  const storage = app.get(ObjectStorage);
  if (storage instanceof DiskObjectStorage) app.use(LOCAL_FILES_PATH, storage.serve);
  // The portal sends files as base64 inside JSON, so upload routes get room for one 5 MB file.
  // Registered first: a body this parser has read is left alone by the stricter one below.
  app.use(UPLOAD_ROUTES, json({ limit: UPLOAD_BODY_LIMIT }));
  // Everything else: application forms carry long free-text answers, nothing more.
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix(API_PREFIX, { exclude: UNPREFIXED_ROUTES });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.enableShutdownHooks();
  if (config.swaggerEnabled) {
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, () => buildOpenApi(app), {
      jsonDocumentUrl: `${API_PREFIX}/docs/openapi.json`,
    });
  }
}
