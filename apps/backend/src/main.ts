import './observability/preload';

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import {
  ValidationPipe,
  Logger,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { HealthController } from './modules/health/health.controller';
import { DevTokenProviderService } from './common/auth/dev-token-provider.service';
import { swaggerOptions } from './swagger';
import {
  ProblemDetailsFilter,
  resolveRequestId,
} from './common/problem-details.filter';
import { createAllowedMethodsResolver, expressRouteStack } from './common/http/allowed-methods';
import { httpTelemetry } from './observability/http-telemetry';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  const apiPrefix = process.env.API_PREFIX || 'api/v1';
  app.setGlobalPrefix(apiPrefix);

  // Correlación X-Request-Id en todas las respuestas (Contrato Coordinado Definitivo M8)
  app.use((req: any, res: any, next: () => void) => {
    const requestId = resolveRequestId(req.headers?.['x-request-id']);
    req.headers['x-request-id'] = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  });

  if (process.env.OTEL_SDK_DISABLED === 'false') {
    app.use(httpTelemetry);
    app.enableShutdownHooks();
  }

  // Validación de Content-Type application/json (415) y límite de 1 MiB (413)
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

  app.useBodyParser('json', { limit: '1mb' });

  // Soporte directo para GET /health en la raíz además de /api/v1/health
  const httpAdapter = app.getHttpAdapter();
  const healthController = app.get(HealthController);
  httpAdapter.get('/health', async (_req: any, res: any) => {
    const body = await healthController.check();
    res.status(200).json(body);
  });

  app.enableCors({
    origin: process.env.CORS_ORIGIN || '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(
    new ProblemDetailsFilter(
      createAllowedMethodsResolver(() =>
        expressRouteStack(app.getHttpAdapter().getInstance()),
      ),
    ),
  );

  const config = new DocumentBuilder()
    .setTitle('DS 2026 API - Módulo 8: Notificaciones, Documentos y Soporte')
    .setDescription(
      'API de Notificaciones, Documentos y Soporte (M8). Contrato común acordado entre el Grupo 7 y el Grupo 10.',
    )
    .setVersion('1.0.0')
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'JWT firmado emitido por M1/Keycloak (verificado contra JWKS) o proveedor local en desarrollo.',
    })
    .addTag('Health')
    .addTag('Eventos')
    .addTag('Notificaciones')
    .addTag('Documentos y QR')
    .addTag('Soporte y Tickets')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  const devSessions = app.get(DevTokenProviderService, { strict: false }).isEnabled();
  SwaggerModule.setup('api/docs', app, document, swaggerOptions(apiPrefix, devSessions));

  const port = process.env.PORT || 3000;
  await app.listen(port);
  logger.log(`Servidor M8 iniciado en puerto ${port} (${apiPrefix})`);
  logger.log(`Documentación Swagger en http://localhost:${port}/api/docs`);
}

bootstrap();
