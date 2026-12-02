# Guía de Inicio y Trabajo en Equipo - Grupo 10 (Módulo 8)

Les armé esta guía para que los **9 integrantes** podamos trabajar de forma súper organizada, sin pisarnos ramas ni código, y con una arquitectura profesional y limpia para la materia.

Todo el proyecto ya está estructurado como un **Monorepo** con NestJS, Arquitectura Hexagonal, TypeScript y **PostgreSQL 16** levantado con Docker Compose.

> **Actualización (diciembre 2026):** al principio usamos Supabase Cloud como base compartida. Hoy el proyecto corre con el Postgres local de `docker-compose.yml` (también el entorno de la presentación, `integracion/m6-grupo12/`). Supabase ya no se usa.

---

## 📌 1. Lo que necesitas tener instalado antes de arrancar

1. **Node.js**: Versión 20 LTS o superior ([Descárgalo gratis acá](https://nodejs.org/)).
2. **Git**: Con tu usuario y mail configurados en tu terminal.
3. **Tu cuenta de GitHub**: Asegúrate de tener acceso al repositorio oficial de la cátedra: `https://github.com/FRRe-DS/2026-10-TPI`.

> 💡 **Nota sobre Docker**:  
> **Docker es necesario**: la base (PostgreSQL), Redis, RabbitMQ y Mailpit se levantan con `docker compose up -d`. Ver `docs/PRUEBAS-LOCALES.md`.

---

## 🚀 2. Paso a Paso: Cómo poner el proyecto en marcha en tu máquina

### Paso 1: Clonar el repositorio
Abre tu terminal en la carpeta donde guardas tus proyectos y clona el repo:
```bash
git clone https://github.com/FRRe-DS/2026-10-TPI.git
cd 2026-10-TPI
```

### Paso 2: Cambiarte a la rama de trabajo `develop`
**Muy importante:** todo nuestro desarrollo se integra en `develop`:
```bash
git checkout develop
git pull origin develop
```

### Paso 3: Instalar dependencias del proyecto
El proyecto usa `npm workspaces`. **Solo hace falta ejecutar `npm install` una sola vez en la raíz** y te instala las dependencias de todo el monorepo (backend, frontend y contratos):
```bash
npm install
```

### Paso 4: Crear tu archivo `.env` (Credenciales que les paso por Teams)
Por seguridad de la nube, las claves y contraseñas de la base de datos **no se suben a GitHub**. 

1. Crea tu archivo `.env` en la raíz copiando la plantilla:
   ```bash
   cp .env.example .env
   ```
2. Los valores de `.env.example` ya apuntan al Postgres local de Docker Compose. Si tenés otro Postgres ocupando el puerto 5432, usá `POSTGRES_PORT=5433` y ajustá `DATABASE_URL`/`DIRECT_URL` a ese puerto.

#### Envío local de emails con Mailpit (opcional)

Para capturar los emails sin enviarlos a destinatarios reales, levanta Mailpit:

```bash
docker compose up -d mailpit
```

En el `.env`, configura `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false` y deja `SMTP_USER` y `SMTP_PASS` vacíos. Los mensajes enviados se pueden consultar en `http://localhost:8025`. Para usar otro servidor SMTP, reemplaza esos valores con la configuración correspondiente; con autenticación, configura ambos `SMTP_USER` y `SMTP_PASS`.

#### Notificaciones de viajes y reservas por RabbitMQ

El backend consume eventos desde la cola durable `m8_notifications_queue` enlazada a dos exchanges de tipo `topic`:

- **`urban_mobility_events`** (M5, M7 y M9): `trip.completed`, `trip.assigned`, `driver.arrived`, `trip.cancelled`, `payment.captured` y eventos de reservas (`reservation.created`, `reservation.confirmed`, `reservation.reminder`, `reservation.modified`, `reservation.activated`, `reservation.cancelled`, `reservation.expired`).
- **`m6.events`** (M6 Grupo 12, configurable mediante `RABBITMQ_M6_EXCHANGE`, `RABBITMQ_M6_EXCHANGE_TYPE` y `RABBITMQ_M6_ROUTING_KEYS`): `trip.created` (ACK sin notificación, ya que `VIAJE_ASIGNADO` corresponde a M5), `trip.arrived`, `trip.started`, `trip.completed` (sin importe no genera comprobante) y `trip.cancelled`.

Para desarrollo local, inicia RabbitMQ con el plugin de administración:

```bash
docker compose up -d rabbitmq
```

Verifica que `RABBITMQ_URL`, `RABBITMQ_EXCHANGE`, `RABBITMQ_QUEUE`, `RABBITMQ_EXCHANGE_TYPE=topic`, `RABBITMQ_TRIP_COMPLETED_ROUTING_KEY=trip.completed` y `RABBITMQ_M6_EXCHANGE=m6.events` coincidan con la configuración del broker. El consumidor declara un exchange DLX durable de tipo `direct` (`RABBITMQ_DLX_EXCHANGE`) y lo enlaza a `notifications.failed` (`RABBITMQ_FAILED_QUEUE`). Los correos reintentables fallidos permanecen como `PENDING` (`PENDIENTE`) durante los tres reintentos, programados con TTL de 30, 60 y 120 segundos. Si se agotan, el evento se publica y confirma en el DLX, y solo las entregas en `PENDING` pasan a `FAILED` (`FALLIDA`) sin reenviar a destinatarios que ya recibieron su correo. Inicia el backend después de RabbitMQ; el consumidor declara las colas y bindings al arrancar.

Cada evento se deduplica de forma compartida entre REST y RabbitMQ mediante `ProcessedEvent` y la clave compuesta `(eventId, recipientUserId)` en `NotificationLog`. Antes de probar contra una base local o remota, aplica las migraciones versionadas de Prisma y genera el cliente:

```bash
npx prisma migrate deploy --schema=apps/backend/prisma/schema.prisma
npm run prisma:generate --workspace=apps/backend
```

Para probar un evento real desde PowerShell con el usuario/contraseña local predeterminados de RabbitMQ (`guest`/`guest`), publica en el exchange de administración:

```powershell
$event = @{
  eventId = [guid]::NewGuid().ToString()
  eventType = "trip.completed"
  timestamp = [DateTime]::UtcNow.ToString("o")
  version = "1.0"
  data = @{
    tripId = "trip-demo-1"
    passengerId = "passenger-demo-1"
    passengerEmail = "prueba@example.com"
    driverId = "driver-demo-1"
    driverName = "Ana"
    totalFare = 4500.50
    currency = "ARS"
    origin = "Origen de prueba"
    destination = "Destino de prueba"
    completedAt = [DateTime]::UtcNow.ToString("o")
  }
}

$publishBody = @{
  properties = @{}
  routing_key = "trip.completed"
  payload = ($event | ConvertTo-Json -Depth 8 -Compress)
  payload_encoding = "string"
} | ConvertTo-Json -Depth 8

$basicAuth = [Convert]::ToBase64String(
  [Text.Encoding]::ASCII.GetBytes("guest:guest")
)

Invoke-RestMethod `
  -Uri "http://localhost:15672/api/exchanges/%2F/urban_mobility_events/publish" `
  -Method Post `
  -Headers @{ Authorization = "Basic $basicAuth" } `
  -ContentType "application/json" `
  -Body $publishBody
```

La respuesta del API de administración debe indicar `routed: true`. En los logs del backend se verá que procesó el evento y, si Mailpit está activo y SMTP configurado, el correo aparecerá en `http://localhost:8025`. Si el proveedor falla, el mismo evento se reintentará con demora; al agotar los intentos, el mensaje queda en `m8_notifications_queue.failed` y el log en `NotificationLog` queda en `FAILED`. Una nueva publicación con el mismo `eventId` reintenta el registro fallido; los eventos ya registrados como `SENT` no generan otro email. Si no se dispone de Docker, se puede usar un RabbitMQ alcanzable configurando `RABBITMQ_URL` y apuntando a su consola de administración para publicar el evento.

Actualmente **`EMAIL` es el único canal de entrega con proveedor implementado** (SMTP). Los canales `SMS` y `PUSH` no tienen proveedor configurado, y las notificaciones sin un email válido del destinatario quedan registradas como `FAILED` sin correos sintéticos ni reintentos automáticos. SMTP no ofrece entrega exactamente una vez: si el servidor acepta el correo y la conexión se pierde antes de confirmar el resultado, un reintento podría entregar un duplicado. El `Message-ID` estable y la deduplicación evitan duplicados en redeliveries confirmadas, pero no pueden eliminar esa limitación del protocolo.

### Paso 5: Generar el cliente de base de datos (Prisma)
Una vez que tengas el `.env` listo, ejecuta este comando para que TypeScript reconozca las tablas y modelos de la base de datos:
```bash
npx prisma generate --schema=apps/backend/prisma/schema.prisma
```
*(Opcional: Si quieres ver las tablas de la base en una interfaz web local, puedes correr `npm run prisma:studio` y abrir `http://localhost:5555`).*

---

## 💻 3. Cómo levantar el proyecto en tu máquina

- **Para iniciar el Backend (API NestJS):**
  ```bash
  npm run dev:backend
  ```
  - La API correrá en: `http://localhost:3000/api/v1`
  - **Swagger UI interactivo**: Entra a [http://localhost:3000/api/docs](http://localhost:3000/api/docs) para ver y probar todos los endpoints disponibles con documentación oficial.

- **Para iniciar el Frontend Dashboard (React / Vite):**
  ```bash
  npm run dev:frontend
  ```
  - Abre en tu navegador: `http://localhost:5173`

### 🐳 Levantar el Sistema Distribuido Completo con Docker Compose (Sin instalar dependencias locales)

Si solo quieres clonar el repositorio, colocar el `.env` y levantar **absolutamente todo** sin tener que instalar dependencias en tu máquina (`npm install`), ejecuta un único comando (levanta **Backend M8**, **Frontend Dashboard M8**, **Simulador M6**, **PostgreSQL**, **Redis con persistencia AOF**, **RabbitMQ** y **Mailpit**):

```bash
docker compose up -d --build
```

1. **Verificar estado de los contenedores y healthchecks:**
   ```bash
   docker compose ps
   ```
2. **Interfaces y endpoints disponibles:**
   - **Frontend Dashboard M8 (React / Vite):** [http://localhost:5173](http://localhost:5173)
   - **API 1 - Backend M8 (Swagger UI):** [http://localhost:3000/api/docs](http://localhost:3000/api/docs)
   - **API 1 - Healthcheck profundo (Postgres + Redis):** [http://localhost:3000/api/v1/health](http://localhost:3000/api/v1/health) y [http://localhost:3000/health](http://localhost:3000/health)
   - **API 2 - Simulador Módulo 6 Viajes (Web UI):** [http://localhost:3001](http://localhost:3001) y [http://localhost:3001/salud](http://localhost:3001/salud)
   - **Mailpit (Bandeja de entrada de correos):** [http://localhost:8025](http://localhost:8025)
   - **RabbitMQ Management (Colas y eventos, `guest`/`guest`):** [http://localhost:15672](http://localhost:15672)
3. **Prueba de reinicio de dependencias y persistencia de volúmenes:**
   ```bash
   docker compose restart postgres redis
   ```
   Tras el reinicio, el backend recupera automáticamente la conexión y los comprobantes/tokens QR persisten en los volúmenes `postgres_data` y `redis_data`.

---

## ⚠️ 4. Indicaciones MUY IMPORTANTES para trabajar (Reglas del Equipo)

Para que seamos un equipo eficiente y no tengamos conflictos de Git ni errores antes de las entregas:

### 1. 🚫 Prohibido hacer push directo a `main` o a `develop`
Ambas ramas están protegidas por reglas de GitHub. Nadie puede subir código directamente a ellas. **Todo cambio entra mediante Pull Request (PR)**.

### 2. Trabajamos en Células de 2 personas (Pair Programming)
Revisen el archivo [ROLES.md](ROLES.md). Estamos divididos en parejas por subdominio:
- **Célula 1**: Notificaciones y Emails (RF-8.1, RF-8.2, RF-8.6, RF-8.8).
- **Célula 2**: Documentos, QR y PDFs (RF-8.3, RF-8.4, RF-8.5).
- **Célula 3**: Soporte y Tickets (RF-8.7).
- **Célula 4**: Frontend Backoffice (React / Vite).
- **Tech Lead (Heber)**: Infraestructura, Supabase, CI/CD, contratos y merges.

### 3. Flujo de Ramas: Siempre salimos desde `develop`
Antes de programar cualquier tarea:
```bash
git checkout develop
git pull origin develop
git checkout -b feat/m8-<tu-celula>-<descripcion-corta>
```
*Ejemplos de nombres de ramas:*
- `feat/m8-qr-generation`
- `feat/m8-tickets-persistence`
- `feat/m8-email-sender`
- `fix/m8-ticket-status-bug`

### 4. Commits claros (Conventional Commits)
Escriban commits claros en presente:
- `feat(support): add endpoint to create support tickets`
- `fix(qr): fix expiration check on single use token`
- `test(notifications): add unit tests for notification service`

### 5. Pull Requests y Revisión Mutua
1. Cuando terminen su tarea, suban la rama:
   ```bash
   git push origin feat/m8-...
   ```
2. Abran el Pull Request en GitHub apuntando hacia la rama **`develop`** (NUNCA hacia `main`).
3. Completen la plantilla del PR y **asignen a su compañero de célula como Reviewer**.
4. Su compañero de célula revisa el código en GitHub y deja su aprobación.
5. Una vez aprobado y con las pruebas de GitHub Actions en verde, se hace **Squash and Merge**.

### 6. Respetar la Arquitectura Hexagonal
El backend está separado en capas (`domain`, `application`, `infrastructure`).
- **El Dominio es sagrado**: No importen librerías de base de datos ni cosas de NestJS dentro de `domain/`.
- Ante cualquier duda de cómo estructurar un archivo, revisen [ARCHITECTURE.md](ARCHITECTURE.md).

---

##  ¿Te trabaste o tienes un error?
  Avisame si te falla algo crack