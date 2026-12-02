# Arquitectura de Software - Módulo 8 (G10-M8)

**Materia**: Desarrollo de Software - 2026  
**Módulo**: M8 - Notificaciones, Documentos y Soporte  
**Grupo**: Grupo 10  

---

## 1. Justificación Tecnológica y Arquitectónica (RNF-01, RNF-02)

Para garantizar **modulación coherente, bajo acoplamiento y alta testabilidad**, el Módulo 8 implementa una **Arquitectura Hexagonal (Puertos y Adaptadores)** dentro de un monorepo administrado con `npm workspaces`:

- **Lenguaje Transversal**: TypeScript en Backend y Frontend para coherencia y tipado de extremo a extremo.
- **Backend Framework**: NestJS, elegido por su sistema de módulos encapsulados (`@Module`), contenedor de inyección de dependencias nativo y soporte de microservicios.
- **Frontend Dashboard**: React + Vite para operaciones internas (gestión de tickets de soporte, tracking de avisos y validación de QR).
- **Contratos Formales**: Especificación OpenAPI 3.1 en `contratos/m8_notificaciones/openapi.yml` y `packages/contracts/openapi.yaml`, con tipos TypeScript compartidos en `packages/contracts`.

---

## 2. Organización en Capas Concétricas (Hexagonal)

Cada submódulo dentro de `apps/backend/src/modules/` respeta estrictamente el principio de inversión de dependencias:

```text
               ┌────────────────────────────────────────────────────────┐
               │                  INFRAESTRUCTURA                       │
               │  • Controllers REST (NestJS)   • RabbitMQ Listeners    │
               │  • Prisma Repositories (Postgres)                      │
               │  • Redis Adapter (QR TTL)      • Nodemailer (Mailpit)  │
               │                                                        │
               │        ┌──────────────────────────────────────┐        │
               │        │              APLICACIÓN              │        │
               │        │  • UseCases (Orquestación de reglas) │        │
               │        │  • DTOs con validaciones             │        │
               │        │  • Interfaces de Servicios (Puertos) │        │
               │        │                                      │        │
               │        │        ┌────────────────────┐        │        │
               │        │        │      DOMINIO       │        │        │
               │        │        │  • Entidades puras │        │        │
               │        │        │  • Value Objects   │        │        │
               │        │        │  • Puertos Salida  │        │        │
               │        │        └────────────────────┘        │        │
               │        └──────────────────────────────────────┘        │
               └────────────────────────────────────────────────────────┘
```

1. **Dominio (`domain/`)**: Contiene la lógica del negocio pura y contratos de puertos (`ports/`) sin dependencias de NestJS, base de datos ni librerías de terceros.
2. **Aplicación (`application/`)**: Orquesta los flujos de negocio mediante Casos de Uso (`use-cases/`) que interactúan exclusivamente a través de puertos.
3. **Infraestructura (`infrastructure/`)**: Implementa los puertos mediante adaptadores tecnológicos (`adapters/` y `persistence/`) sobre Prisma, Redis, RabbitMQ y PDFKit.

---

## 3. Persistencia (RNF-04, RNF-05)

- **Propiedad de los Datos (RNF-05)**: M8 posee sus propias tablas en PostgreSQL y no realiza lecturas ni escrituras directas sobre bases de datos de otros módulos. Todas las integraciones con M5, M6, M7 y M9 se realizan mediante APIs REST o eventos de dominio.
- **Persistencia**: **Prisma ORM** sobre **PostgreSQL 16** (contenedor `postgres:16-alpine` de Docker Compose). Es la base que usan el entorno local, el entorno integrado con M6, la suite E2E y los tests de integración (Testcontainers). El esquema se versiona con migraciones SQL (ver sección 6).
- **Estado Efímero, Idempotencia y TTL (RF-8.3, RNF-08, RNF-09, RNF-11)**: Los códigos QR temporales se persisten en PostgreSQL (`QrVerificationToken`) y se cachean en **Redis** con TTL. Al validarse vía `POST /api/v1/qr/validaciones` (que exige `Idempotency-Key` de 1 a 255 caracteres, compatible con la clave determinista de 72 caracteres de M6), el consumo se realiza de forma atómica (`UPDATE ... WHERE token = $1 AND isUsed = false` + `GETDEL`) y la respuesta idempotente se persiste en Redis para sobrevivir reinicios.
- **Consumo Asíncrono Desacoplado (RF-8.8, RNF-10)**: M6 publica sus eventos nativos en el exchange `m6.events` (configurable vía `RABBITMQ_M6_EXCHANGE`, `RABBITMQ_M6_EXCHANGE_TYPE` y `RABBITMQ_M6_ROUTING_KEYS`) y M8 los consume sin bloquear a M6. M5, M7 y M9 informan sus hitos por HTTP (`POST /api/v1/eventos`, responde `202`), como fija el contrato; M8 además escucha el exchange `urban_mobility_events` para cuando esos módulos incorporen la mensajería (el contrato prevé que los mismos eventos viajen por la cola). `TripCreated` de M6 se reconoce con ACK sin generar notificaciones (`VIAJE_ASIGNADO` corresponde a M5) y `TripCompleted` sin importe no emite comprobantes financieros ficticios.

---

## 4. Contenedores y Dependencias de Infraestructura (RNF-04, Docker Compose)

El archivo [`docker-compose.yml`](docker-compose.yml) define las cuatro dependencias de infraestructura necesarias para ejecutar el microservicio de forma 100% reproducible y aislada:

### Matriz de Servicios en Docker Compose

| Servicio | Contenedor | Imagen OCI | Puertos Expuestos | Persistencia (Volumen) | Healthcheck Configurado |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **PostgreSQL** | `g10_m8_postgres` | `postgres:16-alpine` | `5432:5432` | `postgres_data:/var/lib/postgresql/data` | `pg_isready -U postgres -d m8_db` (interval 5s, timeout 5s, 5 retries) |
| **Redis** | `g10_m8_redis` | `redis:7-alpine` | `6379:6379` | `redis_data:/data` | `redis-cli ping` (interval 5s, timeout 5s, 5 retries) |
| **RabbitMQ** | `g10_m8_rabbitmq` | `rabbitmq:3-management-alpine` | `5672:5672` (AMQP)<br>`15672:15672` (UI) | `rabbitmq_data:/var/lib/rabbitmq` | `rabbitmq-diagnostics check_running` (interval 10s, timeout 5s, 5 retries) |
| **Mailpit** | `g10_m8_mailpit` | `axllent/mailpit:latest` | `1025:1025` (SMTP)<br>`8025:8025` (UI) | Efímero / En memoria | `healthy` por defecto |

### Consolas de Administración Local
- **RabbitMQ Management**: [http://localhost:15672](http://localhost:15672) (Usuario: `guest`, Contraseña: `guest`). Permite monitorear colas, exchanges y tasas de consumo de mensajes.
- **Mailpit Web UI**: [http://localhost:8025](http://localhost:8025). Permite visualizar en tiempo real todos los correos enviados por Nodemailer (notificaciones y reenvío de comprobantes PDF) sin necesidad de conectar un proveedor SMTP real en desarrollo.

### Comandos de Operación
El monorepo cuenta con scripts configurados en el [`package.json`](package.json) raíz:

```bash
# Iniciar todos los contenedores en segundo plano
npm run docker:up

# Verificar estado y healthchecks de los contenedores
docker compose ps

# Ver logs unificados o de un servicio específico
npm run docker:logs
# o: docker compose logs -f postgres redis

# Detener todos los contenedores preservando datos en volúmenes
npm run docker:down

# Aplicar migraciones versionadas de Prisma sobre la base local o remota
npx prisma migrate deploy --schema=apps/backend/prisma/schema.prisma
npm run prisma:generate
```

---

## 5. Empaquetado OCI y Dockerfile Multi-Stage (RNF-04)

Cumpliendo con **RNF-04**, el microservicio M8 Backend se empaqueta en una imagen de contenedor OCI reproducible, basada en `node:22-alpine`, utilizando una estrategia multi-etapa (`multi-stage build`):

1. **Etapa `builder`**:
   - Instala dependencias con `npm ci`.
   - Genera el cliente tipado de Prisma (`prisma generate`).
   - Compila el paquete interno `@g10-m8/contracts` y el microservicio `@g10-m8/backend` (`nest build`).
2. **Etapa `runner`**:
   - Parte de una imagen limpia y minimalista `node:22-alpine`.
   - Copia únicamente los artefactos compilados (`dist/`), `node_modules` y esquemas de Prisma.
   - Configura el usuario seguro sin privilegios `USER node`.
   - Expone el puerto `3000`, define un `HEALTHCHECK` activo contra `/api/v1/health` y aplica únicamente migraciones versionadas al arrancar (`npx --no-install prisma migrate deploy --schema=apps/backend/prisma/schema.prisma`) antes de iniciar Node.js (deteniendo el arranque si alguna migración falla).

### Comandos de Construcción y Ejecución de la Imagen

```bash
# Construir la imagen del backend
docker build -t g10-m8-backend:latest .

# Ejecutar el contenedor
docker run -p 3000:3000 --env-file apps/backend/.env g10-m8-backend:latest
```

---

## 6. Esquema de Datos y Migraciones (RNF-05)

El microservicio es el propietario exclusivo (**RNF-05**) de las siguientes 7 entidades de dominio:

1. **`NotificationLog`**: Bitácora auditable de cada entrega por destinatario (`@@unique([eventId, recipientUserId])`), estado (`PENDING`, `SENT`, `FAILED`), canal (`EMAIL` como único proveedor activo; `PUSH`/`SMS` y destinatarios sin contacto se registran como `FAILED` sin correos sintéticos) y reintentos.
2. **`ProcessedEvent`**: Registro persistente de idempotencia del evento completo (`eventId` + `payloadHash` canónico) compartido entre REST (`POST /api/v1/eventos`) y RabbitMQ.
3. **`DocumentReceipt`**: Comprobante oficial de viaje o reintegro emitido únicamente con importes reales (`>= 0`, `receiptCode` único `REC-2026-XXXXXX`, `tripId`, `paymentId`, `passengerId`, monto, moneda y metadatos).
4. **`QrVerificationToken`**: Token criptográfico para validación de acceso al viaje con control de expiración (`expiresAt`) y consumo atómico único (`isUsed`).
5. **`SupportTicket`**: Incidencias y reclamos de pasajeros y conductores con código `TCK-2026-XXXXXX`, categorización, prioridad y máquina de estados (`OPEN`, `IN_PROGRESS`, `RESOLVED`, `CLOSED`).
6. **`TicketMessage`**: Mensajes cronológicos y auditoría asociados a cada ticket de soporte.
7. **`UserContact`**: Agenda de contactos propia de M8. Guarda el email que informó un evento (por ejemplo, M5) o el claim `email` del token del propio CLIENTE/CONDUCTOR. Con ella M8 completa los destinatarios que llegan solo con `usuarioId` y `rol` (M6, M7) sin consultar a otros módulos.

### Trazabilidad de Esquema y Migraciones SQL

La estructura de la base de datos se mantiene versionada formalmente en:
- `apps/backend/prisma/schema.prisma`: Definición declarativa de modelos y relaciones.
- `apps/backend/prisma/migrations/20261022000000_init/migration.sql`: Migración DDL inicial para PostgreSQL.
- `apps/backend/prisma/migrations/20261130000000_multi_recipient_notifications/migration.sql`: Soporte multi-destinatario en `NotificationLog` y creación de `ProcessedEvent`.
- `apps/backend/prisma/migrations/20261201000000_add_qr_replaced_at/migration.sql`: `replacedAt` en `QrVerificationToken` (QR reemplazado → `409`).
- `apps/backend/prisma/migrations/20261202000000_add_user_contacts/migration.sql`: Tabla `UserContact` (agenda de contactos).
- `apps/backend/prisma/migrations/20261203000000_add_notification_event_type/migration.sql`: `eventType` en `NotificationLog` (filtro `tipoEvento` de `GET /notificaciones`).
- `apps/backend/prisma/migrations/migration_lock.toml`: Bloqueo de proveedor (`postgresql`).

Para desplegar y aplicar migraciones de forma controlada (sin `prisma db push --accept-data-loss`):
```bash
# Aplicar migraciones SQL pendientes (local Docker / CI-CD / producción)
npx prisma migrate deploy --schema=apps/backend/prisma/schema.prisma
```

---

## 7. Pipeline de Integración Continua (RNF-07, CI)

El repositorio cuenta con un pipeline automatizado de GitHub Actions configurado en [`.github/workflows/ci.yml`](.github/workflows/ci.yml) que valida en cada `push` o `pull_request` a `main` y `develop`:

1. **Instalación limpia de dependencias** (`npm ci`).
2. **Generación automática de Prisma Client** (`npm run prisma:generate`) para garantizar tipado estático en el runner.
3. **Validación estricta de linters y TypeScript** (`npm run lint` / `tsc --noEmit`).
4. **Ejecución del 100% de la suite de pruebas unitarias y de integración** (`npm run test`).
5. **Compilación de todos los workspaces** (`npm run build`).
6. **Validación de reproducibilidad del contenedor Docker** (`docker build -t g10-m8-backend:test .`).

