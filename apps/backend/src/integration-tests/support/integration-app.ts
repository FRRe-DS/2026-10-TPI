import {
  INestApplication,
  UnsupportedMediaTypeException,
  ValidationPipe,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import type { Response } from 'superagent';
import { AppModule } from '../../app.module';
import { PrismaService } from '../../common/prisma.service';
import { RedisService } from '../../common/redis.service';
import { DevTokenProviderService, DevTokenRequest } from '../../common/auth';
import {
  ProblemDetailsFilter,
  resolveRequestId,
} from '../../common/problem-details.filter';
import { createAllowedMethodsResolver, expressRouteStack } from '../../common/http/allowed-methods';
import { HealthController } from '../../modules/health/health.controller';
import { NotificationSenderPort } from '../../modules/notifications/domain/ports/notification-sender.port';
import { TripCompletedConsumer } from '../../modules/notifications/infrastructure/messaging/trip-completed.consumer';
import {
  InMemoryRedisDouble,
  NoopTripCompletedConsumer,
  RecordingNotificationSender,
} from './test-doubles';
import {
  TEST_DB_RUN_ID_ENV,
  TEST_DB_URL_ENV,
  assertTemporaryDatabaseUrl,
} from './temporary-database.guard';
import { TemporaryDatabase } from './temporary-database';

export interface IntegrationApp {
  app: INestApplication;
  /** Cliente PrismaService REAL conectado a la base temporal (también usado por la app). */
  prisma: PrismaService;
  /** Preparación/limpieza protegida por el guardián. */
  database: TemporaryDatabase;
  /** Doble del puerto de correo (registra mensajes en memoria). */
  mailer: RecordingNotificationSender;
  /** Cliente HTTP (supertest) contra la aplicación NestJS de prueba. */
  http(): ReturnType<typeof request>;
  /** Emite un JWT RS256 real firmado con la clave efímera de pruebas del proveedor local. */
  issueBearerToken(req?: DevTokenRequest): string;
  close(): Promise<void>;
}

/**
 * Crea la aplicación NestJS COMPLETA (AppModule real) conectada a la base temporal.
 *
 * Reales: controladores, validación, casos de uso, repositorios Prisma, PrismaService y
 * PostgreSQL (Testcontainers).
 * Reemplazados por dobles (FUERA del alcance de esta suite): SMTP, Redis y RabbitMQ.
 *
 * La conexión proviene exclusivamente del contenedor (variables que publica el
 * globalSetup). No se carga ningún `.env` ni se conecta a Supabase.
 */
export async function createIntegrationApp(): Promise<IntegrationApp> {
  const url = process.env[TEST_DB_URL_ENV];
  const runId = process.env[TEST_DB_RUN_ID_ENV];
  if (!url || !runId) {
    throw new Error(
      'No hay base temporal disponible. Ejecutá las pruebas con "npm run test:integration" ' +
        '(el globalSetup de Jest levanta PostgreSQL con Testcontainers).',
    );
  }

  // Guardián previo a cualquier conexión.
  assertTemporaryDatabaseUrl(url);

  // Cualquier cliente Prisma accidental usará la base temporal, nunca una base compartida.
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
  process.env.NODE_ENV = 'test';
  process.env.AUTH_DEV_TOKEN_PROVIDER_ENABLED = 'true';
  delete process.env.AUTH_JWKS_URI;

  const prisma = new PrismaService({ datasourceUrl: url });
  const mailer = new RecordingNotificationSender();
  let app: INestApplication | undefined;

  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(RedisService)
      .useValue(new InMemoryRedisDouble())
      .overrideProvider(NotificationSenderPort)
      .useValue(mailer)
      .overrideProvider(TripCompletedConsumer)
      .useValue(new NoopTripCompletedConsumer())
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    // Misma configuración HTTP que apps/backend/src/main.ts (prefijo, correlación, RFC 9457 y validación global).
    app.setGlobalPrefix('api/v1');
    app.use((req: any, res: any, next: () => void) => {
      const requestId = resolveRequestId(req.headers?.['x-request-id']);
      req.headers['x-request-id'] = requestId;
      res.setHeader('X-Request-Id', requestId);
      next();
    });
    app.use((req: any, _res: any, next: (err?: any) => void) => {
      const method = (req.method || '').toUpperCase();
      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        const contentType = req.headers?.['content-type'];
        const contentLength = Number(req.headers?.['content-length'] ?? 0);
        if (
          contentType &&
          contentLength > 0 &&
          !String(contentType).toLowerCase().includes('application/json')
        ) {
          return next(
            new UnsupportedMediaTypeException(
              'El Content-Type del cuerpo debe ser application/json.',
            ),
          );
        }
      }
      next();
    });
    (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' });

    const httpAdapter = app.getHttpAdapter();
    const healthController = app.get(HealthController);
    httpAdapter.get('/health', async (_req: any, res: any) => {
      const body = await healthController.check();
      res.status(200).json(body);
    });

    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(
      new ProblemDetailsFilter(
        createAllowedMethodsResolver(() =>
          expressRouteStack(app.getHttpAdapter().getInstance()),
        ),
      ),
    );
    await app.init();

    const database = new TemporaryDatabase(prisma, url, runId);
    await database.verifyIdentity(); // falla rápido si no es la base temporal

    const running = app;
    const devTokenProvider = running.get(DevTokenProviderService);
    return {
      app: running,
      prisma,
      database,
      mailer,
      http: () => request(running.getHttpServer()),
      issueBearerToken: (req?: DevTokenRequest) =>
        `Bearer ${devTokenProvider.issueToken(req).access_token}`,
      close: async () => {
        try {
          await running.close();
        } finally {
          await prisma.$disconnect();
        }
      },
    };
  } catch (error) {
    // Liberar recursos aunque falle la preparación.
    try {
      await app?.close();
    } finally {
      await prisma.$disconnect().catch(() => undefined);
    }
    throw error;
  }
}

/** Parser binario de supertest para descargas (PDF). */
export function binaryParser(
  res: Response,
  callback: (err: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  res.setEncoding('binary');
  res.on('data', (chunk: string) => chunks.push(Buffer.from(chunk, 'binary')));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}
