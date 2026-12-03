# Distribución de estudio para el coloquio — M8 (Grupo 10)

Presentación: **jueves 03/12/2026, somos el 2.º grupo**. En el coloquio individual cada uno
tiene que explicar **una funcionalidad completa**: API → negocio → persistencia →
infraestructura (Redis, RabbitMQ, etc.) → integración con otros módulos. No alcanza con que
funcione: hay que explicar cómo está hecho y por qué.

La distribución sigue las células de [`ROLES.md`](../ROLES.md): **4 células de 2 integrantes y
el Tech Lead**. Dentro de cada célula, los dos acuerdan quién es el integrante **A** y quién el
**B**. El guion de la demo y el mapa técnico completo están en
[`docs/PRESENTACION.md`](PRESENTACION.md); las pruebas manuales de cada RF, en
[`INSTALACION-Y-PRUEBAS.md`](../INSTALACION-Y-PRUEBAS.md).

> Todas las rutas de backend son relativas a `apps/backend/src/`. El modelo de datos está en
> `apps/backend/prisma/schema.prisma`.

---

## 1. Resumen: qué estudia cada uno

| Célula | Integrante | Funcionalidad del coloquio | RF / RNF | Paso del guion |
|---|---|---|---|---|
| 1. Notificaciones | A | Eventos del M6 por RabbitMQ: colas, reintentos automáticos, DLX, idempotencia; seguimiento y reintento manual | RF-8.8, RF-8.1, RF-8.6, RNF-09, RNF-10, RNF-13 | 3 (asincronismo) y 6 (reintento) |
| 1. Notificaciones | B | Avisos por HTTP (`POST /eventos`) de M5, M7 y M9, incluidas las reservas, y agenda de contactos | RF-8.1, RF-8.2 | 4 y 6 (agenda) |
| 2. Documentos | A | QR de un solo uso | RF-8.3, RNF-08, RNF-11, RNF-19 | 3 (QR) |
| 2. Documentos | B | Comprobante PDF y reenvío | RF-8.4, RF-8.5, RNF-07 (Testcontainers) | 5 |
| 3. Soporte | A | Tickets: creación con JWT, roles e `Idempotency-Key`; modelo y persistencia | RF-8.7, RNF-09, RNF-12 | 7 |
| 3. Soporte | B | Tickets: máquina de estados, reapertura, historial, regla del 422, enmascarado en logs | RF-8.7, RNF-19 | 7 |
| 4. Panel | A | Backoffice: tickets y notificaciones desde el panel | RNF-15 (+ RF-8.7, RF-8.6 desde la UI) | 4 y 7 (en el panel) |
| 4. Panel | B | Panel: validador de QR, comprobantes y simulador de eventos | RNF-15 (+ RF-8.3, RF-8.4 desde la UI) | 3 y 5 (en el panel) |
| Tech Lead | — | Arquitectura, decisiones, seguridad, Docker, integración real con el M6 del Grupo 12; observabilidad, k6, CI y E2E | RNF-02, 04, 05, 12, 14, 16, 17, 18, 20 | 1, 2 y 3 |

Los integrantes de la célula 4 recorren su funcionalidad **empezando por la pantalla**: qué
hace la UI, qué endpoint llama y cómo sigue en el backend hasta la base. Lo que no es una
funcionalidad del módulo (observabilidad, k6, CI con CodeQL y E2E) lo defiende el Tech Lead.

**Repaso**: los dos integrantes de cada célula se toman examen mutuamente. Además, la célula 4
repasa con la 2 (QR y comprobantes) y con la 3 (tickets), porque muestran lo mismo desde el
panel. El Tech Lead repasa con todos.

---

## 2. Base común: lo que TODOS tienen que saber (1 hora)

El profe puede preguntar cualquiera de estas cosas a cualquiera.

1. **Qué es M8**: notificaciones, documentos (QR y PDF) y soporte. Los 8 RF en la tabla del
   `README.md`. M8 **no decide nada del viaje**: reacciona a lo que informan los otros módulos.
2. **Arquitectura hexagonal** (`ARQUITECTURA.md` §2): `domain/` (puertos e invariantes, sin
   NestJS ni Prisma) → `application/` (casos de uso) → `infrastructure/` (controladores,
   Prisma, Nodemailer, PDFKit, RabbitMQ). Ejemplo para decir: el puerto
   `modules/documents/domain/ports/receipt-pdf-generator.port.ts` y su adaptador
   `infrastructure/adapters/pdfkit-receipt-pdf.adapter.ts`; cambiar PDFKit no toca el negocio.
3. **Recorrido de un request**: `main.ts` → `JwtAuthGuard` (401) → `RolesGuard` (403) →
   `ValidationPipe` con los DTO (400) → controlador → servicio o caso de uso → puerto →
   repositorio Prisma → Postgres. Los errores salen en formato **RFC 9457**
   (`application/problem+json`) desde `common/problem-details.filter.ts`.
4. **Infraestructura** (`docker-compose.yml`): Postgres (datos propios de M8), Redis (TTL del QR,
   caché, `Idempotency-Key`), RabbitMQ (eventos de M6), Mailpit (captura los emails),
   Keycloak (tokens, en el entorno integrado).
5. **Las 7 tablas**: `NotificationLog`, `ProcessedEvent`, `UserContact`, `DocumentReceipt`,
   `QrVerificationToken`, `SupportTicket`, `TicketMessage`.
6. **Idempotencia** (RNF-09): el mismo `eventoId` o la misma `Idempotency-Key` no duplican
   avisos, comprobantes ni tickets. Si se repite la clave con otro cuerpo → 422
   (`common/contract-security.util.ts`).
7. **Integración**: el M6 del Grupo 12 es **real** (su código sin cambios). Comparten Keycloak y
   RabbitMQ; cada módulo tiene su propia base (RNF-05). M6 publica `trip.*` en `m6.events` y
   llama a `POST /qr/validaciones`. M5, M7 y M9 informan por HTTP con `POST /eventos`.
8. **De dónde sale el email**: M6 y M7 mandan solo `usuarioId` y `rol`. M8 tiene una **agenda
   propia** (`UserContact`) con los emails que informó otro módulo (M5) o que vinieron en el
   token del propio usuario. **M8 nunca consulta a otros módulos.** Sin email → el aviso queda
   `FALLIDA` con su motivo.
9. **Solo EMAIL tiene proveedor real**. `PUSH` y `SMS` quedan `FALLIDA`: no inventamos envíos.
10. **Cómo levantar todo**: `node integracion/m6-grupo12/verificar.mjs` (ver `PRESENTACION.md` §1).

---

## 3. Distribución por célula

Para cada integrante: qué archivos leer **en orden** y qué le pueden preguntar. Estudiar con el
código abierto y, si se puede, con el entorno levantado mirando los logs y Mailpit.

### Célula 1 — Notificaciones y asincronismo (RF-8.1, 8.2, 8.6, 8.8)

#### Integrante A — Eventos del M6 por RabbitMQ y reintentos (RF-8.8, RF-8.6)

| Capa | Archivos |
|---|---|
| Entrada | Cola `m8_notifications_queue`, exchange `m6.events`, routing keys `trip.*`; y `modules/notifications/infrastructure/controllers/notifications.controller.ts` (`GET /notificaciones`, `/intentos`, `POST /reintentos`) |
| Infraestructura | `modules/notifications/infrastructure/messaging/trip-completed.consumer.ts` (declara colas y bindings, reintentos 30 s / 60 s / 120 s con TTL, DLX `notifications.failed`) |
| Negocio | `.../messaging/m6-event.mapper.ts` (traduce `DriverArrived`, `TripStarted`, `TripCompleted`), `application/event-idempotency.util.ts`, `application/use-cases/send-notification.use-case.ts`, `application/notifications.service.ts` (`retry`: solo se reintenta lo `FALLIDA`) |
| Persistencia | `.../persistence/prisma-notification-log.repository.ts` → `NotificationLog` (único por `eventId` + destinatario; estado, intentos, último error) y `ProcessedEvent` |
| Integración | El M6 del Grupo 12 publica y sigue; no espera a M8 |

Mostrar: RabbitMQ (`http://localhost:15672`) → *Exchanges → m6.events* durante la demo, el email
en Mailpit y `node integracion/m6-grupo12/reintento-en-vivo.mjs` (FALLIDA → ENVIADA).

Preguntas probables:
- ¿Qué pasa si M8 está caído cuando M6 publica? (la cola es durable, los mensajes esperan)
- ¿Qué pasa si el mismo evento llega dos veces? (`ProcessedEvent` + clave única; no se reenvía a quien ya lo recibió)
- ¿Cómo funcionan los reintentos automáticos? ¿Por qué con TTL en colas y no con `setTimeout`? (sobreviven a un reinicio del backend)
- ¿Cuándo un mensaje va a la *dead letter*? ¿Qué estado queda en `NotificationLog`?
- ¿Qué diferencia hay entre el reintento automático y el manual (`POST /reintentos`)?
- ¿Qué estados tiene un aviso? (`PENDIENTE`, `ENVIADA`, `FALLIDA`)
- ¿Por qué `trip.created` se confirma (ACK) sin notificar? (`VIAJE_ASIGNADO` le corresponde a M5)

#### Integrante B — Avisos por HTTP, reservas y agenda de contactos (RF-8.1, RF-8.2)

| Capa | Archivos |
|---|---|
| API | `modules/events/events.controller.ts` (`POST /eventos`, responde 202) |
| Negocio | `modules/notifications/domain/event-types.ts` (tipos de viaje y `RESERVA_*`), `application/notification-channel.resolver.ts`, `application/use-cases/send-notification.use-case.ts` |
| Agenda | `.../interceptors/contact-capture.interceptor.ts` (toma el email del token), `application/contact-directory.service.ts` |
| Persistencia | `.../persistence/prisma-contact-directory.repository.ts` → `UserContact`; `NotificationLog` |
| Infraestructura | `.../adapters/nodemailer-email.adapter.ts` → Mailpit |
| Integración | M5 (`VIAJE_SOLICITADO`, `VIAJE_ASIGNADO`), M7 (`PAGO_CAPTURADO`) y M9 (reservas) con sus cuentas de servicio de Keycloak (rol `*-be` → `SERVICIO`) |
| Pruebas | `e2e/assignment.test.mjs` (aviso de asignación por email, de punta a punta) |

Preguntas probables:
- ¿De dónde sale el email si M7 solo manda el id? (agenda propia; decisión del equipo)
- ¿Por qué no consultar el email al M2 o a Keycloak? (contrato: "M8 no consulta a otros módulos"; RNF-05)
- ¿Qué eventos de reserva acepta M8 y a quién avisa en cada uno?
- ¿Qué pasa con un evento repetido? (respuesta idempotente 202, no se duplica el aviso)
- ¿Qué pasa con un evento fuera de contrato, como el `solicitudId` de M5? (400 por validación del DTO)

### Célula 2 — Documentos (RF-8.3, 8.4, 8.5)

#### Integrante A — QR de un solo uso (RF-8.3)

| Capa | Archivos |
|---|---|
| API | `modules/documents/infrastructure/controllers/documents.controller.ts` (`POST /viajes/{id}/qr`, `POST /qr/validaciones`) |
| Negocio | `.../use-cases/generate-qr.use-case.ts`, `verify-qr.use-case.ts`, `domain/qr-payload-privacy.ts`, `domain/exceptions/qr-replaced.exception.ts` |
| Persistencia | `.../persistence/prisma-qr-token.repository.ts` → `QrVerificationToken` (consumo atómico) |
| Infraestructura | `common/redis.service.ts` (TTL, QR activo por viaje) |
| Integración | M6 llama a `POST /qr/validaciones` antes de iniciar el viaje |
| Pruebas | `integration-tests/documents-qr.integration.spec.ts`, `e2e/qr-replay.test.mjs` |

Preguntas probables:
- ¿Por qué es de un solo uso aunque lleguen dos validaciones al mismo tiempo? (actualización condicional atómica en Postgres, RNF-08)
- ¿Qué guarda Redis y qué pasa si Redis se reinicia? (Postgres es la fuente de verdad; Redis acelera y vence)
- ¿Qué datos lleva el QR? (un token opaco `qr_<hex>`, sin datos personales, RNF-19)
- ¿Puede un cliente generar el QR de un viaje ajeno? (no: 403; `notifications/application/trip-participants.service.ts`)
- ¿Qué responde el segundo uso? (`409 /errores/qr-usado`)

#### Integrante B — Comprobante PDF y reenvío (RF-8.4, RF-8.5)

| Capa | Archivos |
|---|---|
| API | `documents.controller.ts` (`/comprobantes`, `/pdf`, `/reenvios`) |
| Negocio | `.../use-cases/issue-receipt.use-case.ts`, `register-receipt.use-case.ts`, `generate-receipt-pdf.use-case.ts`, `resend-receipt.use-case.ts`, `application/receipt-policy.util.ts` |
| Persistencia | `.../persistence/prisma-receipt.repository.ts` → `DocumentReceipt` |
| Infraestructura | `.../adapters/pdfkit-receipt-pdf.adapter.ts` (PDFKit) y Nodemailer (adjunto) |
| Integración | `PAGO_CAPTURADO` de M7 (solo id y rol) |
| Pruebas | `integration-tests/documents-receipts.integration.spec.ts` con Testcontainers |

Preguntas probables:
- ¿Cuándo se emite un comprobante y cuándo no? (sin importe no hay comprobante; no se inventan datos)
- ¿Qué pasa si M7 informa dos veces el mismo pago? (no se duplica el comprobante)
- ¿Quién puede pedir el reenvío? ¿A qué email se manda? (el contacto vigente de la agenda)
- ¿Qué es Testcontainers y por qué una base temporal por test? (tema 25 de la investigación)

### Célula 3 — Soporte y tickets (RF-8.7)

#### Integrante A — Creación del ticket: seguridad, modelo y persistencia

Recorrido: crear un ticket (`POST /tickets`) desde que llega el token hasta que se guarda.

| Capa | Archivos |
|---|---|
| Seguridad | `common/auth/jwt-auth.guard.ts` (401), `common/auth/roles.guard.ts` (403), `common/auth/jwt-auth.service.ts` (firma con JWKS de Keycloak, emisor, `aud`/`azp`, roles) |
| API | `modules/support/infrastructure/controllers/support.controller.ts` (`POST /tickets`, `GET /tickets`, `GET /tickets/{id}`); DTO en `application/dto/support.dto.ts` |
| Negocio | El `usuarioId` sale del `sub` del token, no del cuerpo; un OPERADOR no crea tickets a nombre de otro (403) |
| Persistencia | `.../persistence/prisma-support-ticket.repository.ts` → `SupportTicket` (número de ticket, referencia a viaje, reserva o pago) |
| Infraestructura | `common/contract-security.util.ts` (`Idempotency-Key` + hash del cuerpo en Redis) |
| Pruebas | `integration-tests/support-tickets.integration.spec.ts` |

Preguntas probables:
- ¿Cómo se valida un token? ¿Qué pasa si vence? (401 RFC 9457)
- ¿Qué diferencia hay entre 401 y 403?
- ¿Qué pasa si mando la misma `Idempotency-Key` con otro cuerpo? (422; con el mismo cuerpo devuelve la respuesta guardada)
- ¿Por qué el ticket guarda la referencia a un viaje, reserva o pago sin consultar a ese módulo? (RNF-05)

#### Integrante B — Estados, reapertura e historial

| Capa | Archivos |
|---|---|
| API | `support.controller.ts` (`PATCH /tickets/{id}`, `GET /tickets/{id}/historial`) |
| Negocio | `modules/support/application/support.service.ts` (transiciones válidas, reapertura RESUELTO → EN_REVISION) |
| Persistencia | `prisma-support-ticket.repository.ts` → `TicketMessage` (historial de cambios de estado) |
| Privacidad | `common/privacy-masking.util.ts` (enmascarado de datos sensibles en los logs) |

Preguntas probables:
- ¿Qué transiciones son válidas? ¿Por qué RESUELTO sin `resolucion` da 422 y no 400? (es regla de negocio, no de formato)
- ¿Cómo se guarda el historial? ¿Se borra algo alguna vez?
- ¿Qué datos se enmascaran en los logs y cómo? (RNF-19)

### Célula 4 — Panel de operadores (RNF-15)

#### Integrante A — Backoffice: tickets y notificaciones

| Capa | Archivos |
|---|---|
| UI | `apps/frontend/src/modules/tickets/TicketsBackoffice.tsx`, `components/` (tabla, filtros, detalle, cambio de estado, historial), `ticketService.ts`; sección *Notificaciones* de `apps/frontend/src/App.tsx` (botón *Reintentar*) |
| Autenticación | `apps/frontend/src/auth.ts` (`authenticatedFetch`) |
| API | `GET/POST /tickets`, `PATCH /tickets/{id}`, `GET /tickets/{id}/historial`, `POST /notificaciones/{id}/reintentos` |
| Resto del recorrido | Igual que la célula 3 (tickets) y la célula 1 A (reintento) |
| Pruebas | `ticketService.test.ts` |

Preguntas probables:
- ¿Cómo obtiene el token el panel y cómo lo manda?
- ¿Qué estados muestra el panel mientras espera, cuando falla y cuando recupera? (RNF-15)
- ¿Por qué la búsqueda tiene *debounce* y cancela los pedidos anteriores? (no saturar la API ni mostrar resultados viejos)

#### Integrante B — Validador de QR, comprobantes y simulador

| Capa | Archivos |
|---|---|
| UI | `apps/frontend/src/modules/qr/QrValidatorPanel.tsx`, `apps/frontend/src/qr-validator.ts`, `apps/frontend/src/simulator.ts`, sección *Comprobantes PDF* de `App.tsx` |
| API | `POST /viajes/{id}/qr`, `POST /qr/validaciones`, `POST /eventos`, `GET /comprobantes/{id}/pdf` |
| Resto del recorrido | Igual que la célula 2 (QR y comprobante) |
| Pruebas | `qr-validator.test.ts`, `simulator.test.ts` |

Preguntas probables:
- ¿Qué muestra el panel ante 401, 403, 409 y 422?
- ¿Por qué el simulador del panel usa `POST /eventos` y no rutas propias?
- ¿Por qué el simulador del backend está apagado por defecto? (`/simulator/*` inventa datos; solo con `M8_SIMULATOR_ENABLED=true`)

### Tech Lead

Arquitectura, decisiones, seguridad (Keycloak/JWT), Docker e integración real con el M6 (pasos
1 a 3 del guion). Además defiende lo que no es una funcionalidad del módulo:

| Tema | Dónde está |
|---|---|
| Observabilidad (RNF-14): OpenTelemetry → Grafana Cloud | `apps/backend/src/observability/`, `observability/`, `docs/OBSERVABILITY.md` |
| Performance (RNF-16): campaña de carga k6 | `scripts/k6/` (`mixed.js`, `README.md`) |
| Automatización (RNF-17): lint, tests, build, CodeQL, E2E y GHCR | `.github/workflows/ci.yml`, `e2e/` |

---

## 4. Matriz de cobertura (TP2 y TP3)

Cada requisito tiene un titular que lo explica y un suplente que lo puede cubrir.

| Requisito | Etapa | Titular | Suplente |
|---|---|---|---|
| RF-8.1 Notificaciones de viaje | — | Célula 1 A (RabbitMQ), Célula 1 B (HTTP) | Tech Lead |
| RF-8.2 Notificaciones de reserva | — | Célula 1 B | Célula 1 A |
| RF-8.3 QR | — | Célula 2 A | Célula 4 B |
| RF-8.4 Comprobante PDF | — | Célula 2 B | Célula 4 B |
| RF-8.5 Reenvío | — | Célula 2 B | Célula 2 A |
| RF-8.6 Seguimiento y reintentos | — | Célula 1 A | Célula 4 A |
| RF-8.7 Tickets | — | Célula 3 A y B | Célula 4 A |
| RF-8.8 Consumo asíncrono | — | Célula 1 A | Tech Lead |
| RNF-05 Propiedad de datos | TP1-TP2 | Tech Lead | Célula 1 B |
| RNF-07 Pruebas (integración, E2E) | TP1-TP3 | Célula 2 B (Testcontainers), Tech Lead (E2E) | Célula 3 A |
| RNF-08 Concurrencia | TP1-TP3 | Célula 2 A | Célula 1 A |
| RNF-09 Idempotencia | TP2 | Célula 1 A (eventos), Célula 3 A (`Idempotency-Key`) | Célula 1 B |
| RNF-10 Mensajería | TP2 | Célula 1 A | Tech Lead |
| RNF-11 Caché y vencimiento | TP2 | Célula 2 A | Célula 3 A |
| RNF-12 Seguridad | TP2-TP3 | Tech Lead | Célula 3 A |
| RNF-13 Resiliencia | TP2-TP3 | Célula 1 A | Tech Lead |
| RNF-14 Salud y diagnóstico | TP2-TP3 | Tech Lead | Célula 2 A (`/health` 503) |
| RNF-15 Usabilidad | TP3 | Célula 4 A y B | — |
| RNF-16 Performance (k6) | TP3 | Tech Lead | — |
| RNF-17 Automatización (CI) | TP2-TP3 | Tech Lead | — |
| RNF-18 Portabilidad | TP3 | Tech Lead | Célula 2 A |
| RNF-19 Privacidad y auditoría | TP3 | Célula 2 A (QR), Célula 3 B (logs) | Célula 2 B |
| RNF-20 Documentación | TP1-TP3 | Tech Lead | todos |

---

## 5. Cómo estudiar (hoy y mañana)

1. **Base común** (sección 2): 1 hora, todos.
2. **Tu funcionalidad**: abrí los archivos de tu tabla en orden y escribí en una hoja el
   recorrido en 6 o 7 pasos, desde que llega el request o el evento hasta que se guarda en la
   base y se manda el email. Eso es lo que vas a contar.
3. **Probala**: con el entorno levantado, seguí tu RF en `INSTALACION-Y-PRUEBAS.md` y mirá qué
   cambia en la base (Prisma Studio: `npm run prisma:studio`), en Mailpit y en RabbitMQ.
4. **Swagger** (`http://localhost:3000/api/docs`): practicá tu endpoint del contrato con una
   respuesta correcta y una de error. El token se obtiene con
   `node integracion/m6-grupo12/token.mjs`.
5. **Tus tests**: leé los `*.spec.ts` de tu módulo. Te sirven de ejemplo de cada regla.
6. **Repaso en célula**: tu compañero te hace las preguntas probables de tu sección; vos le
   hacés las de él. Después cada uno explica en 3 minutos el RF del otro (por si falta alguien).
7. **Mañana**: llegar con el entorno ya levantado (lo prepara el Tech Lead) y saber en qué paso
   del guion te toca hablar.
