# Guion de la presentación final — M8 (Grupo 10)

Presentamos **2.º**, después del Grupo 2. El TP final pide:

- demostrar en vivo **todos los RF**;
- mostrar la integración con otro módulo real;
- tener el entorno y los datos de prueba **listos antes de empezar**;
- un coloquio individual por integrante.

Este documento ordena todo eso. La puesta en marcha técnica del entorno está en
[`integracion/m6-grupo12/README.md`](../integracion/m6-grupo12/README.md).

---

## 1. Antes de presentar

### El día anterior, en la máquina de la presentación (con internet)

```bash
git switch main && git pull
POSTGRES_PORT=5433 integracion/m6-grupo12/levantar.sh   # descarga M6, imágenes y build
node integracion/m6-grupo12/demo.mjs                      # tiene que terminar 18 OK, 0 con error
```

Después **cortar internet** y volver a levantar (`levantar.sh bajar` y `levantar.sh`) para
confirmar que arranca sin red. El script no descarga nada si M6 ya está en el commit probado.

### 30 minutos antes

```bash
POSTGRES_PORT=5433 integracion/m6-grupo12/levantar.sh
node integracion/m6-grupo12/preparar-presentacion.mjs     # tiene que terminar 17 OK, 0 con error
```

`preparar-presentacion.mjs` carga los datos de prueba usando las APIs reales con tokens de
Keycloak y guarda los IDs en `integracion/m6-grupo12/.presentacion.json`:

| Dato | Para qué RF |
|---|---|
| Email de cliente1 y conductor1 en la agenda de M8 (tomado de su token) | Base de todo |
| Un viaje real completo en M6, con avisos de llegada, inicio y fin ENVIADOS | 8.1, 8.8 |
| El pago de ese viaje informado por M7 (solo id y rol) → comprobante PDF | 8.4, 8.5 |
| Una reserva de M9 creada y confirmada | 8.2 |
| Tres tickets: ABIERTO, EN_REVISION y RESUELTO | 8.7 |
| Un aviso FALLIDO de un cliente que M8 no conoce | 8.6 |

### Pestañas abiertas en el navegador

1. **Panel de M8**: http://localhost:5173
2. **Mailpit**: http://localhost:8025 (los correos llegan en vivo)
3. **RabbitMQ**: http://localhost:15672 (`guest`/`guest`), en *Exchanges → m6.events* y *Queues*
4. **Swagger de M8**: http://localhost:3000/api/docs
5. **Swagger de M6**: http://localhost:3006/api/docs

Además, una terminal en la raíz del repo con letra grande.

---

## 2. Guion (unos 15 minutos)

| # | Tiempo | Qué se muestra | Cómo | RF |
|---|---|---|---|---|
| 1 | 2 min | Alcance de M8 y sus 8 RF | Tabla de RF del `README.md` | — |
| 2 | 2 min | Arquitectura: hexagonal, Postgres, Redis, RabbitMQ, Mailpit, Keycloak; con quién se integra M8 | Diagrama de `integracion/m6-grupo12/README.md` | — |
| 3 | 4 min | **Viaje real con el M6 del Grupo 12**: llegada, QR, inicio validado por M8, QR reusado rechazado, fin | `node integracion/m6-grupo12/demo.mjs --pausado` (Enter en cada paso). Mostrar Mailpit y RabbitMQ entre pasos. | 8.1, 8.3, 8.8 |
| 4 | 1 min | Notificaciones de reserva | Panel → *Notificaciones*: las de la reserva preparada. Opcional: *Simulador* → evento de M9 en vivo. | 8.2 |
| 5 | 2 min | Comprobante: descargar el PDF y reenviarlo | Panel → *Comprobantes PDF* con el viaje preparado. Ver el adjunto en Mailpit. | 8.4, 8.5 |
| 6 | 2 min | Seguimiento y reintento: aviso FALLIDO con su motivo; M5 informa el contacto; reintento → ENVIADA | `node integracion/m6-grupo12/reintento-en-vivo.mjs` (el paso 3 se puede hacer con el botón *Reintentar* del panel) | 8.6 |
| 7 | 2 min | Tickets: los tres estados, cambiar estado, historial. Pasar a RESUELTO sin resolución da 422 (regla de negocio). | Panel → *Soporte & Tickets* | 8.7 |

### Qué decir en cada punto clave

- **Paso 3, integración real.** M6 no es un simulador: es el código del Grupo 12 sin cambios.
  Comparten Keycloak (los tokens se validan con JWKS) y RabbitMQ (M6 publica `trip.*` en
  `m6.events`). Cada módulo tiene su propia base.
- **Paso 3, QR.** El QR no expone datos personales. Es de un solo uso: el consumo es atómico
  en Postgres con caché en Redis, y el segundo uso devuelve `409 /errores/qr-usado`.
- **Paso 3, asincronismo (RF-8.8).** M6 no espera a M8: publica y sigue. Si M8 está caído, los
  mensajes esperan en la cola. Hay colas de reintento y una *dead letter*.
- **Paso 6, agenda de contactos.** M6 y M7 informan solo `usuarioId` y `rol`. M8 recuerda el
  email que informó otro módulo (M5) o que vino en el token del propio usuario, y nunca
  consulta datos de otros módulos. Si no lo conoce, el aviso queda FALLIDO con su motivo.
- **Idempotencia.** El mismo `eventoId` o la misma `Idempotency-Key` no duplican avisos,
  comprobantes ni tickets.

### Si algo falla en vivo

| Problema | Plan B |
|---|---|
| M6 o Keycloak no levantan | `docker compose up -d` (stack propio de M8 con el simulador de M6) y `node scripts/smoke/m8-smoke.mjs`, que cubre todos los RF (51 chequeos). |
| La demo corta en un paso | Mostrar el mismo flujo ya hecho con el viaje preparado (`.presentacion.json`) en el panel y en Mailpit. |
| El aviso FALLIDO ya se usó | Volver a correr `preparar-presentacion.mjs`: genera datos nuevos sin borrar los anteriores. |

---

## 3. Coloquio individual: mapa por funcionalidad

Cada integrante recorre una funcionalidad completa: **API → negocio → persistencia →
infraestructura → integración**. Las rutas son relativas a `apps/backend/src/`.

| Funcionalidad | API | Negocio | Persistencia | Infraestructura | Integración |
|---|---|---|---|---|---|
| **QR de un solo uso** (8.3) | `modules/documents/infrastructure/controllers/documents.controller.ts` | `.../use-cases/generate-qr.use-case.ts`, `verify-qr.use-case.ts`, `domain/qr-payload-privacy.ts` | `.../persistence/prisma-qr-token.repository.ts` (modelo `QrVerificationToken`) | `common/redis.service.ts` (TTL y caché) | M6 llama a `POST /qr/validaciones` al iniciar el viaje |
| **Eventos de M6 por RabbitMQ** (8.1, 8.8) | — (cola `m6.events`, `trip.*`) | `.../messaging/m6-event.mapper.ts`, `application/event-idempotency.util.ts` | `prisma-notification-log.repository.ts` (`NotificationLog`, `ProcessedEvent`) | `.../messaging/trip-completed.consumer.ts` (colas, reintentos, DLX) | M6 del Grupo 12 publica `DriverArrived`, `TripStarted`, `TripCompleted` |
| **Eventos REST de otros módulos** (8.1, 8.2) | `modules/simulator/events.controller.ts` (`POST /eventos`) | `application/notification-channel.resolver.ts`, `use-cases/send-notification.use-case.ts` | `NotificationLog` | `infrastructure/adapters/nodemailer-email.adapter.ts` → Mailpit | M5, M7 y M9 con sus cuentas de servicio |
| **Seguimiento y reintentos** (8.6) | `.../controllers/notifications.controller.ts` (`/notificaciones`, `/intentos`, `/reintentos`) | `application/notifications.service.ts` (`retry`) | `NotificationLog` (estado, intentos, último error) | Reintentos con backoff en `send-notification.use-case.ts` | Panel de operadores |
| **Agenda de contactos** (8.1, 8.6) | `.../interceptors/contact-capture.interceptor.ts` | `application/contact-directory.service.ts` | `.../persistence/prisma-contact-directory.repository.ts` (`UserContact`) | — | Email informado por M5 o por el token (Keycloak); M6 y M7 mandan solo id y rol |
| **Comprobante PDF y reenvío** (8.4, 8.5) | `documents.controller.ts` (`/comprobantes`, `/pdf`, `/reenvios`) | `use-cases/issue-receipt.use-case.ts`, `application/receipt-policy.util.ts`, `resend-receipt.use-case.ts` | `.../persistence/prisma-receipt.repository.ts` (`DocumentReceipt`) | `.../adapters/pdfkit-receipt-pdf.adapter.ts` (PDFKit), Nodemailer | `PAGO_CAPTURADO` de M7 |
| **Tickets de soporte** (8.7) | `modules/support/infrastructure/controllers/support.controller.ts` | `modules/support/application/support.service.ts` (máquina de estados) | `.../persistence/prisma-support-ticket.repository.ts` (`SupportTicket`, `TicketMessage`) | `Idempotency-Key` en Redis (`common/contract-security.util.ts`) | Referencia a viaje, reserva o pago |
| **Seguridad y autenticación** (RNF-12) | `common/auth/jwt-auth.guard.ts`, `roles.guard.ts` | `common/auth/jwt-auth.service.ts` (JWKS, emisor, `aud` o `azp`, roles) | — | JWKS de Keycloak con caché | Realm `ds-2026-realm` compartido con M6 |
| **Panel de operadores** (RNF-15) | `apps/frontend/src/App.tsx` | `apps/frontend/src/modules/tickets/`, `simulator.ts`, `qr-validator.ts` | — (consume la API) | Vite y Docker | Token de desarrollo o de Keycloak |

La asignación de cada integrante sale de las células de [`ROLES.md`](../ROLES.md).

### Preguntas probables

- ¿Por qué el QR es de un solo uso aunque dos validaciones lleguen al mismo tiempo?
  (consumo atómico)
- ¿Qué pasa si llega dos veces el mismo evento? (idempotencia por `eventoId` y hash del cuerpo)
- ¿Qué pasa si M8 está caído cuando M6 publica? (cola durable, reintentos, *dead letter*)
- ¿De dónde sale el email si M7 solo manda el id? (agenda propia, sin consultar otros módulos)
- ¿Cómo se valida un token? (firma RS256 contra JWKS, emisor, `aud`/`azp`, vencimiento, roles)
- ¿Por qué arquitectura hexagonal? (puertos en `domain/ports`, adaptadores intercambiables:
  Prisma, Nodemailer, PDFKit)
