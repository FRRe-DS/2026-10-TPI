# Distribución de estudio para el coloquio — M8 (Grupo 10)

Presentación: **jueves 03/12/2026, somos el 2.º grupo**. En el coloquio individual cada uno
tiene que explicar **una funcionalidad completa**: API → negocio → persistencia →
infraestructura (Redis, RabbitMQ, etc.) → integración con otros módulos. No alcanza con que
funcione: hay que explicar cómo está hecho y por qué.

Esta guía reparte el estudio según **lo que cada uno hizo en TP2 y TP3** (sale del historial de
git y de los PR). Presentan y defienden **8 integrantes**; todo el módulo queda repartido entre
ellos (ver la matriz de cobertura de la sección 4). El guion de la demo y el mapa técnico completo están en
[`docs/PRESENTACION.md`](PRESENTACION.md); las pruebas manuales de cada RF, en
[`INSTALACION-Y-PRUEBAS.md`](../INSTALACION-Y-PRUEBAS.md).

> Todas las rutas de backend son relativas a `apps/backend/src/`. El modelo de datos está en
> `apps/backend/prisma/schema.prisma`.

---

## 1. Resumen: quién estudia qué

| Célula | Integrante | Funcionalidad del coloquio | RF / RNF | Paso del guion |
|---|---|---|---|---|
| 1. Notificaciones | **Diego** (Dieg0saave06) | Eventos del M6 por RabbitMQ: colas, reintentos automáticos, DLX, idempotencia | RF-8.8, RF-8.1, RNF-09, RNF-10, RNF-13 | 3 (asincronismo) |
| 1. Notificaciones | **Martín López Soto** | Aviso de viaje por HTTP (`POST /eventos`), agenda de contactos y reintento manual | RF-8.1, RF-8.6, RNF-07 (E2E) | 6 (completo) |
| 2. Documentos | **Luca Villalba** | QR de un solo uso | RF-8.3, RNF-08, RNF-11, RNF-19 | 3 (QR) |
| 2. Documentos | **Santino Arechavala** (Burpla) | Comprobante PDF y reenvío | RF-8.4, RF-8.5, RNF-07 (Testcontainers) | 5 |
| 3. Soporte | **Lucas Ghione** | Tickets completo: creación con JWT e `Idempotency-Key`, estados, reapertura, historial, regla del 422 | RF-8.7, RNF-09, RNF-19 (logs) | 7 |
| 4. Panel | **Agustín Carrasco Serra** | Avisos de reserva del M9 (y su vista en el backoffice) | RF-8.2, RNF-15 | 4 |
| 4. Panel | **Mauro Stegmayer** | Panel: validador de QR y simulador de eventos | RNF-15 (+ RF-8.3 desde la UI) | 3 y 4 (en el panel) |
| Tech Lead | **Heber Matta** | Arquitectura, decisiones, seguridad, integración real con el M6 del Grupo 12; además observabilidad, k6 y CI | RNF-02, 04, 05, 12, 14, 16, 17, 18, 20 | 1, 2 y 3 |

Por qué así: cada uno defiende lo que hizo. Martín hizo el E2E del aviso de asignación por
email, así que toma el aviso por HTTP y todo el paso 6 del guion: el aviso queda FALLIDO por
falta de contacto, M5 informa el email (agenda) y el reintento manual lo pasa a ENVIADA. Diego
explica el reintento automático; Martín, el manual. Lucas toma RF-8.7 completo, incluida la
seguridad de la creación del ticket. Agustín hizo el backoffice y además la integración de
reservas del M9 (#27), por eso toma RF-8.2. Lo transversal de TP3 que no es una funcionalidad
del módulo (observabilidad, k6, CI y CodeQL) lo defiende Heber (sección 3, *Tech Lead*).

**Grupos de repaso** (se toman examen mutuamente la noche anterior): Diego, Martín y Agustín
(notificaciones); Luca y Mauro (QR); Santino y Lucas (comprobantes y tickets). Heber repasa con
todos.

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
   avisos, comprobantes ni tickets. Si se repite la clave con otro cuerpo → 422 (`common/contract-security.util.ts`).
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

Para cada uno: qué hizo (para recordarlo), qué archivos leer **en orden** y qué le pueden
preguntar. Estudiar con el código abierto y, si se puede, con el entorno levantado mirando los
logs y Mailpit.

### Célula 1 — Notificaciones y asincronismo (RF-8.1, 8.2, 8.6, 8.8)

#### Diego — Eventos del M6 por RabbitMQ (RF-8.8)

Hizo: notificaciones por email con Nodemailer, validación de DTO, idempotencia (TP1/TP2), el
consumidor oficial de RabbitMQ (#13) y los reintentos con backoff y *dead letter* (#14).

| Capa | Archivos |
|---|---|
| Entrada (no hay HTTP) | Cola `m8_notifications_queue`, exchange `m6.events`, routing keys `trip.*` |
| Infraestructura | `modules/notifications/infrastructure/messaging/trip-completed.consumer.ts` (declara colas y bindings, reintentos 30 s / 60 s / 120 s con TTL, DLX `notifications.failed`) |
| Negocio | `.../messaging/m6-event.mapper.ts` (traduce `DriverArrived`, `TripStarted`, `TripCompleted` a nuestros tipos), `application/event-idempotency.util.ts`, `application/use-cases/send-notification.use-case.ts` |
| Persistencia | `.../persistence/prisma-notification-log.repository.ts` → `NotificationLog` (único por `eventId` + destinatario) y `ProcessedEvent` |
| Integración | El M6 del Grupo 12 publica y sigue; no espera a M8 |

Mostrar: RabbitMQ (`http://localhost:15672`) → *Exchanges → m6.events* durante la demo y el email en Mailpit.

Preguntas probables:
- ¿Qué pasa si M8 está caído cuando M6 publica? (la cola es durable, los mensajes esperan)
- ¿Qué pasa si el mismo evento llega dos veces? (`ProcessedEvent` + clave única; no se reenvía a quien ya lo recibió)
- ¿Cómo funcionan los reintentos? ¿Por qué con TTL y no con `setTimeout`? (sobreviven a un reinicio del backend)
- ¿Cuándo un mensaje va a la *dead letter*? ¿Qué estado queda en `NotificationLog`?
- ¿Por qué `trip.created` se confirma (ACK) sin notificar? (`VIAJE_ASIGNADO` le corresponde a M5)

#### Martín — Aviso de viaje por HTTP, agenda de contactos y reintento manual (RF-8.1, RF-8.6)

Hizo: las pruebas E2E desplegadas (`e2e/assignment.test.mjs` y `e2e/qr-replay.test.mjs`) y la
evidencia en `docs/evidence/` (#31).

Tu recorrido es el paso 6 del guion: un aviso queda FALLIDO porque M8 no conoce el email, M5
informa el contacto y el reintento manual lo pasa a ENVIADA.

| Capa | Archivos |
|---|---|
| API | `modules/events/events.controller.ts` (`POST /eventos`, responde 202); `modules/notifications/infrastructure/controllers/notifications.controller.ts` (`GET /notificaciones`, `/intentos`, `POST /reintentos`) |
| Negocio | `modules/notifications/domain/event-types.ts`, `application/notification-channel.resolver.ts`, `application/use-cases/send-notification.use-case.ts`, `application/notifications.service.ts` (`retry`: solo se reintenta lo `FALLIDA`) |
| Agenda | `.../interceptors/contact-capture.interceptor.ts` (toma el email del token), `application/contact-directory.service.ts` |
| Persistencia | `.../persistence/prisma-contact-directory.repository.ts` → `UserContact`; `NotificationLog` (estado, intentos, último error, `eventType` para el filtro `tipoEvento`; paginación en SQL) |
| Infraestructura | `.../adapters/nodemailer-email.adapter.ts` → Mailpit |
| Integración | M5 informa `VIAJE_SOLICITADO`/`VIAJE_ASIGNADO` con su cuenta de servicio de Keycloak; el panel tiene el botón *Reintentar* |

Mostrar: `node integracion/m6-grupo12/reintento-en-vivo.mjs` (FALLIDA → M5 informa el contacto →
reintento → ENVIADA) y tu test E2E de asignación (publica, espera el email en Mailpit, revisa la
cola de reintento).

Preguntas probables:
- ¿De dónde sale el email si M7 solo manda el id? (agenda propia; decisión del equipo)
- ¿Por qué no consultar el email al M2 o a Keycloak? (contrato: "M8 no consulta a otros módulos"; RNF-05)
- ¿Qué estados tiene un aviso y cuándo cambia cada uno? (`PENDIENTE`, `ENVIADA`, `FALLIDA`)
- ¿Qué diferencia hay entre el reintento automático (Diego, con colas) y el manual (el tuyo, por API)?
- ¿Qué valida tu E2E y en qué momento corre? (solo en PR de `develop` a `main`, contra el stack en Docker)
- ¿Qué pasa con un evento fuera de contrato, como el `solicitudId` de M5? (400 por validación del DTO)

### Célula 2 — Documentos y seguridad (RF-8.3, 8.4, 8.5)

#### Luca — QR de un solo uso (RF-8.3)

Hizo: el generador y validador de QR (#2), la refactorización hexagonal con consumo atómico
(#4), el reemplazo de QR con Redis y 409 (#21), tokens opacos y enmascarado de datos (#23), el
503 de `/health` sin Postgres (#11) y el Docker Compose (#8, #9).

| Capa | Archivos |
|---|---|
| API | `modules/documents/infrastructure/controllers/documents.controller.ts` (`POST /viajes/{id}/qr`, `POST /qr/validaciones`) |
| Negocio | `.../use-cases/generate-qr.use-case.ts`, `verify-qr.use-case.ts`, `domain/qr-payload-privacy.ts`, `domain/exceptions/qr-replaced.exception.ts` |
| Persistencia | `.../persistence/prisma-qr-token.repository.ts` → `QrVerificationToken` (consumo atómico) |
| Infraestructura | `common/redis.service.ts` (TTL, QR activo por viaje) |
| Integración | M6 llama a `POST /qr/validaciones` antes de iniciar el viaje |

Preguntas probables:
- ¿Por qué es de un solo uso aunque lleguen dos validaciones al mismo tiempo? (actualización condicional atómica en Postgres, RNF-08)
- ¿Qué guarda Redis y qué pasa si Redis se reinicia? (Postgres es la fuente de verdad; Redis acelera y vence)
- ¿Qué datos lleva el QR? (un token opaco `qr_<hex>`, sin datos personales, RNF-19)
- ¿Puede un cliente generar el QR de un viaje ajeno? (no: 403; `notifications/application/trip-participants.service.ts`)
- ¿Qué responde el segundo uso? (`409 /errores/qr-usado`)

#### Santino — Comprobante PDF y reenvío (RF-8.4, RF-8.5)

Hizo: comprobantes PDF y su reenvío (TP1), separación del PDF en un adaptador, las pruebas de
integración con Testcontainers (#10) y la emisión automática de comprobantes (#19).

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

#### Lucas — Tickets completo (RF-8.7)

Hizo: el puerto hexagonal y la máquina de estados (#6), la reapertura RESUELTO → EN_REVISION y
el historial (#12), y el enmascarado de datos en los logs de los servicios (#42).

Tu recorrido: crear un ticket (`POST /tickets`) desde que llega el token hasta que se guarda, y
después cambiarle el estado hasta RESUELTO.

| Capa | Archivos |
|---|---|
| Seguridad | `common/auth/jwt-auth.guard.ts` (401), `common/auth/roles.guard.ts` (403), `common/auth/jwt-auth.service.ts` (firma con JWKS de Keycloak, emisor, `aud`/`azp`, roles) |
| API | `modules/support/infrastructure/controllers/support.controller.ts` (crear, listar, detalle, cambiar estado, historial) |
| Negocio | `modules/support/application/support.service.ts` (transiciones válidas, reapertura). El `usuarioId` sale del `sub` del token, no del cuerpo |
| Persistencia | `.../persistence/prisma-support-ticket.repository.ts` → `SupportTicket` y `TicketMessage` (historial) |
| Infraestructura | `common/contract-security.util.ts` (`Idempotency-Key` + hash del cuerpo en Redis) |
| Integración | El ticket referencia un viaje, una reserva o un pago de otro módulo, sin consultarlo |

Preguntas probables:
- ¿Qué transiciones son válidas? ¿Por qué RESUELTO sin `resolucion` da 422 y no 400? (es regla de negocio, no de formato)
- ¿Cómo se guarda el historial? ¿Se borra algo alguna vez?
- ¿Qué diferencia hay entre 401 y 403? ¿Puede un OPERADOR crear un ticket a nombre de otro? (no: 403)
- ¿Qué pasa si mando la misma `Idempotency-Key` con otro cuerpo? (422; con el mismo cuerpo devuelve la respuesta guardada)
- ¿Qué datos se enmascaran en los logs y cómo? (`common/privacy-masking.util.ts`)

### Célula 4 — Panel de operadores (RNF-15)

#### Agustín — Avisos de reserva del M9 (RF-8.2)

Hizo: el simulador de eventos del frontend, la integración de reservas del M9 (#27), la
compatibilidad con el contrato de M6 (#33) y el backoffice de operadores (#30).

| Capa | Archivos |
|---|---|
| API | `modules/events/events.controller.ts` (`POST /eventos` con `RESERVA_*`) |
| Negocio | `modules/notifications/domain/event-types.ts` (los tipos `RESERVA_CREADA`, `CONFIRMADA`, `RECORDATORIO`, etc.), `send-notification.use-case.ts` |
| Persistencia | `NotificationLog` |
| UI | `apps/frontend/src/modules/tickets/TicketsBackoffice.tsx` y `components/`, sección *Notificaciones* de `App.tsx` |
| Integración | M9 (Grupo 9) con su cuenta de servicio `grupo-09` (rol `reservas-be` → `SERVICIO`) |

Preguntas probables:
- ¿Qué eventos de reserva acepta M8 y a quién avisa en cada uno?
- ¿Cómo se maneja un evento repetido de M9? (respuesta idempotente 202)
- ¿Qué estados muestra el panel mientras espera, cuando falla y cuando recupera? (RNF-15)

#### Mauro — Validador de QR y simulador en el panel

Hizo: el simulador de eventos de M5, M6, M7 y M9 (#17) y el validador interactivo de QR (#34).

| Capa | Archivos |
|---|---|
| UI | `apps/frontend/src/modules/qr/QrValidatorPanel.tsx`, `apps/frontend/src/qr-validator.ts`, `apps/frontend/src/simulator.ts`, `apps/frontend/src/auth.ts` (token) |
| API | `POST /viajes/{id}/qr`, `POST /qr/validaciones`, `POST /eventos` |
| Resto del recorrido | Igual que Luca (QR): caso de uso, `QrVerificationToken`, Redis |
| Pruebas | `qr-validator.test.ts`, `simulator.test.ts` |

Preguntas probables:
- ¿Cómo obtiene el token el panel y cómo lo manda? (`authenticatedFetch`)
- ¿Qué muestra el panel ante 401, 403, 409 y 422?
- ¿Por qué el simulador del backend está apagado por defecto? (`/simulator/*` inventa datos; solo con `M8_SIMULATOR_ENABLED=true`)

### Tech Lead — Heber: lo transversal de TP3

Además de arquitectura, decisiones, seguridad e integración con M6 (pasos 1 a 3 del guion),
Heber defiende lo que no es una funcionalidad del módulo:

| Tema | Dónde está |
|---|---|
| Observabilidad (RNF-14): OpenTelemetry → Grafana Cloud | `apps/backend/src/observability/`, `observability/`, `docs/OBSERVABILITY.md` |
| Performance (RNF-16): campaña de carga k6 | `scripts/k6/` (`mixed.js`, `README.md`) |
| Automatización (RNF-17): lint, tests, build, CodeQL, E2E y GHCR | `.github/workflows/ci.yml` |

---

## 4. Matriz de cobertura (TP2 y TP3)

Cada requisito tiene un titular que lo explica y un suplente que lo puede cubrir.

| Requisito | Etapa | Titular | Suplente |
|---|---|---|---|
| RF-8.1 Notificaciones de viaje | — | Diego (RabbitMQ), Martín (HTTP) | Heber |
| RF-8.2 Notificaciones de reserva | — | Agustín | Martín |
| RF-8.3 QR | — | Luca | Mauro |
| RF-8.4 Comprobante PDF | — | Santino | Luca |
| RF-8.5 Reenvío | — | Santino | Luca |
| RF-8.6 Seguimiento y reintentos | — | Martín (manual), Diego (automático) | Heber |
| RF-8.7 Tickets | — | Lucas | Santino |
| RF-8.8 Consumo asíncrono | — | Diego | Martín |
| RNF-05 Propiedad de datos | TP1-TP2 | Heber | Martín |
| RNF-07 Pruebas (integración, E2E) | TP1-TP3 | Santino (Testcontainers), Martín (E2E) | Heber |
| RNF-08 Concurrencia | TP1-TP3 | Luca | Diego |
| RNF-09 Idempotencia | TP2 | Diego (eventos), Lucas (`Idempotency-Key`) | Luca |
| RNF-10 Mensajería | TP2 | Diego | Heber |
| RNF-11 Caché y vencimiento | TP2 | Luca | Lucas |
| RNF-12 Seguridad | TP2-TP3 | Heber | Lucas |
| RNF-13 Resiliencia | TP2-TP3 | Diego | Luca (`/health` 503) |
| RNF-14 Salud y diagnóstico | TP2-TP3 | Heber | Luca (`/health` 503) |
| RNF-15 Usabilidad | TP3 | Mauro, Agustín | — |
| RNF-16 Performance (k6) | TP3 | Heber | — |
| RNF-17 Automatización (CI) | TP2-TP3 | Heber | Martín (E2E en CI) |
| RNF-18 Portabilidad | TP3 | Heber | Luca (Docker) |
| RNF-19 Privacidad y auditoría | TP3 | Luca (QR), Lucas (logs) | Santino |
| RNF-20 Documentación | TP1-TP3 | Heber | todos |

---

## 5. Cómo estudiar (hoy y mañana)

1. **Base común** (sección 2): 1 hora, todos.
2. **Tu funcionalidad**: abrí los archivos de tu tabla en orden y escribí en una hoja el
   recorrido en 6 o 7 pasos, desde que llega el request o el evento hasta que se guarda en la
   base y se manda el email. Eso es lo que vas a contar.
3. **Probala**: con el entorno levantado, seguí tu RF en `INSTALACION-Y-PRUEBAS.md` y mirá qué
   cambia en la base (Prisma Studio: `npm run prisma:studio`), en Mailpit y en RabbitMQ.
4. **Tus tests**: leé los `*.spec.ts` de tu módulo. Te sirven de ejemplo de cada regla.
5. **Repaso en grupo**: tus compañeros de grupo te hacen las preguntas probables de tu sección;
   vos les hacés las de ellos. Después cada uno explica en 3 minutos el RF de otro (por si falta
   alguien).
6. **Mañana**: llegar con el entorno ya levantado (lo prepara Heber) y saber en qué paso del
   guion te toca hablar.
