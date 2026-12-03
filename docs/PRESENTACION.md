# Guion de la presentación final — M8 (Grupo 10)

Presentamos **2.º**, después del Grupo 2. El TP final pide:

- demostrar en vivo **todos los RF**;
- mostrar la integración con otro módulo real;
- tener el entorno y los datos de prueba **listos antes de empezar**;
- un coloquio individual por integrante.

Este documento ordena todo eso. La instalación en la PC de la presentación y las pruebas
manuales de cada RF están en [`INSTALACION-Y-PRUEBAS.md`](../INSTALACION-Y-PRUEBAS.md); el
detalle técnico del entorno, en [`integracion/m6-grupo12/README.md`](../integracion/m6-grupo12/README.md).

---

## 1. Antes de presentar

Los scripts son Node puro: los mismos comandos sirven en Windows (PowerShell o cmd), Linux y
macOS. Se corren desde la raíz del repo.

### Una vez, en la PC de la presentación (Windows, con internet)

Instalar [Docker Desktop](https://www.docker.com/products/docker-desktop/) (motor WSL 2, con
6 GB o más de memoria en *Settings → Resources*), [Git for Windows](https://git-scm.com/) y
[Node.js 22 LTS](https://nodejs.org/). Después, en PowerShell:

```powershell
git clone https://github.com/FRRe-DS/2026-10-TPI.git
cd 2026-10-TPI
copy .env.example .env                       # el entorno integrado no necesita otros valores
node integracion/m6-grupo12/verificar.mjs    # tiene que terminar en "TODO OK"
```

`verificar.mjs` revisa la PC (Node, git, Docker, memoria, puertos, `.env`), levanta todo
(clona M6, descarga imágenes, construye: la primera vez tarda varios minutos) y corre la demo
(18 chequeos), el smoke test (51) y la carga de datos de la presentación (17). Con
`--completo` además instala dependencias y corre los tests unitarios y de integración. La
salida de cada paso queda en `integracion/m6-grupo12/.verificacion/`.

Si ya hay un Postgres en el puerto 5432, poner `POSTGRES_PORT=5433` en el `.env`.

Después **cortar internet** y confirmar que arranca sin red:

```powershell
node integracion/m6-grupo12/levantar.mjs bajar
node integracion/m6-grupo12/verificar.mjs    # sin red usa las imágenes ya construidas
```

### 30 minutos antes

```powershell
git pull                                                  # solo si hubo cambios (con internet)
node integracion/m6-grupo12/verificar.mjs                 # levanta, prueba y carga los datos
node integracion/m6-grupo12/limpiar.mjs                   # borra lo que dejaron las pruebas
```

El último paso de `verificar.mjs` es `preparar-presentacion.mjs`, que carga los datos de prueba usando las APIs reales con tokens de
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
5. **Swagger de M6**: http://localhost:3006/docs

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
| M6 o Keycloak no levantan | `docker compose up -d` (stack propio de M8) y `node scripts/smoke/m8-smoke.mjs`, que cubre todos los RF (51 chequeos). El simulador de M6 de ese stack (puerto 3001) usa `/simulator/*`: para mostrarlo, descomentar `M8_SIMULATOR_ENABLED=true` en el `.env` antes de levantar. |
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
| **Eventos REST de otros módulos** (8.1, 8.2) | `modules/events/events.controller.ts` (`POST /eventos`) | `application/notification-channel.resolver.ts`, `use-cases/send-notification.use-case.ts` | `NotificationLog` | `infrastructure/adapters/nodemailer-email.adapter.ts` → Mailpit | M5, M7 y M9 con sus cuentas de servicio |
| **Seguimiento y reintentos** (8.6) | `.../controllers/notifications.controller.ts` (`/notificaciones`, `/intentos`, `/reintentos`) | `application/notifications.service.ts` (`retry`) | `NotificationLog` (estado, intentos, último error) | Reintentos con backoff en `send-notification.use-case.ts` | Panel de operadores |
| **Agenda de contactos** (8.1, 8.6) | `.../interceptors/contact-capture.interceptor.ts` | `application/contact-directory.service.ts` | `.../persistence/prisma-contact-directory.repository.ts` (`UserContact`) | — | Email informado por M5 o por el token (Keycloak); M6 y M7 mandan solo id y rol |
| **Comprobante PDF y reenvío** (8.4, 8.5) | `documents.controller.ts` (`/comprobantes`, `/pdf`, `/reenvios`) | `use-cases/issue-receipt.use-case.ts`, `application/receipt-policy.util.ts`, `resend-receipt.use-case.ts` | `.../persistence/prisma-receipt.repository.ts` (`DocumentReceipt`) | `.../adapters/pdfkit-receipt-pdf.adapter.ts` (PDFKit), Nodemailer | `PAGO_CAPTURADO` de M7 |
| **Tickets de soporte** (8.7) | `modules/support/infrastructure/controllers/support.controller.ts` | `modules/support/application/support.service.ts` (máquina de estados) | `.../persistence/prisma-support-ticket.repository.ts` (`SupportTicket`, `TicketMessage`) | `Idempotency-Key` en Redis (`common/contract-security.util.ts`) | Referencia a viaje, reserva o pago |
| **Seguridad y autenticación** (RNF-12) | `common/auth/jwt-auth.guard.ts`, `roles.guard.ts` | `common/auth/jwt-auth.service.ts` (JWKS, emisor, `aud` o `azp`, roles) | — | JWKS de Keycloak con caché | Realm `ds-2026-realm` compartido con M6 |
| **Panel de operadores** (RNF-15) | `apps/frontend/src/App.tsx` | `apps/frontend/src/modules/tickets/`, `simulator.ts`, `qr-validator.ts` | — (consume la API) | Vite y Docker | Token de desarrollo o de Keycloak |

### Quién presenta qué

Por células, según [`ROLES.md`](../ROLES.md): 4 células de 2 integrantes (A y B, lo acuerdan
entre ellos) y el Tech Lead. Cada uno explica su funcionalidad con la fila del mapa de arriba y
conduce el paso del guion indicado. Qué leer, en qué orden y qué preguntas esperar está en
[`DISTRIBUCION-ESTUDIO.md`](DISTRIBUCION-ESTUDIO.md).

| Célula | Integrante | Funcionalidad | RF / RNF | Paso del guion |
|---|---|---|---|---|
| 1. Notificaciones | A | Eventos de M6 por RabbitMQ (colas, reintentos, DLX, idempotencia); seguimiento y reintento manual | 8.1, 8.6, 8.8 | 3 (asincronismo) y 6 (reintento) |
| 1. Notificaciones | B | Eventos REST (`POST /eventos`) de M5, M7 y M9, y agenda de contactos | 8.1, 8.2 | 4 y 6 (agenda) |
| 2. Documentos | A | QR de un solo uso (generación, consumo atómico, viaje ajeno) | 8.3 | 3 (QR) |
| 2. Documentos | B | Comprobante PDF y reenvío | 8.4, 8.5 | 5 |
| 3. Soporte | A | Tickets: creación con JWT, roles e `Idempotency-Key`; modelo y persistencia | 8.7 | 7 |
| 3. Soporte | B | Tickets: máquina de estados, reapertura, historial, regla del 422 | 8.7 | 7 |
| 4. Panel | A | Panel: tickets y notificaciones | RNF-15 | 4 y 7 (en el panel) |
| 4. Panel | B | Panel: QR, comprobantes y simulador de eventos | RNF-15 | 3 y 5 (en el panel) |
| Tech Lead | — | Arquitectura, decisiones, seguridad (Keycloak/JWT), Docker, integración con M6; observabilidad, k6, CI y E2E | RNF-02, 04, 05, 12, 14, 16, 17, 18 | 1, 2 y 3 |

### Preguntas probables

- ¿Por qué el QR es de un solo uso aunque dos validaciones lleguen al mismo tiempo?
  (consumo atómico)
- ¿Qué pasa si llega dos veces el mismo evento? (idempotencia por `eventoId` y hash del cuerpo)
- ¿Qué pasa si M8 está caído cuando M6 publica? (cola durable, reintentos, *dead letter*)
- ¿De dónde sale el email si M7 solo manda el id? (agenda propia, sin consultar otros módulos)
- ¿Cómo se valida un token? (firma RS256 contra JWKS, emisor, `aud`/`azp`, vencimiento, roles)
- ¿Qué pasa si se usa un método que la ruta no tiene? (`405` con el encabezado `Allow`, en
  `common/http/allowed-methods.ts` y `common/problem-details.filter.ts`)
- ¿Puede un cliente generar el QR de un viaje de otro? (no: si M8 ya recibió avisos del viaje
  y el cliente no participa, `403`; `notifications/application/trip-participants.service.ts`)
- ¿Por qué el simulador está apagado? (`/simulator/*` completa datos ficticios; solo con
  `M8_SIMULATOR_ENABLED=true` y nunca en producción. Los hitos reales entran por `POST /eventos`)
- ¿Cómo se asegura que las rutas respeten el contrato? (`common/auth/contract-routes.spec.ts`
  compara cada ruta y sus roles con `openapi.yml`; si alguien agrega una de más, el test falla)
- ¿Cómo se filtra y pagina `GET /notificaciones`? (en la base, con el total real; `tipoEvento`
  se guarda en `NotificationLog.eventType`)
- ¿Por qué arquitectura hexagonal? (puertos en `domain/ports`, adaptadores intercambiables:
  Prisma, Nodemailer, PDFKit)
