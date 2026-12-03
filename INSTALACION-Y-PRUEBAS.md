# Instalación y pruebas del M8 (Grupo 10)

Guía para clonar el repositorio en una PC nueva con Windows, levantar el sistema completo
(M8 junto con el M6 real del Grupo 12) y probarlo, primero en forma automática y después a
mano, funcionalidad por funcionalidad.

Todos los comandos se escriben en **PowerShell**, parados en la carpeta del repositorio. Los
mismos comandos funcionan en Linux y macOS (cambiando `copy` por `cp`).

---

## 1. Requisitos

| Programa | Versión | Para qué |
|---|---|---|
| Docker Desktop | Actual, con motor WSL 2 | Corre todos los servicios en contenedores |
| Git for Windows | Actual | Clonar este repositorio y el de M6 |
| Node.js | 22 LTS o superior | Scripts de arranque, pruebas y demo |

Además:

- **Memoria:** en Docker Desktop, *Settings > Resources*, asignar 6 GB o más. El sistema
  usa unos 4 GB: Keycloak, dos bases Postgres, RabbitMQ, dos backends y el panel.
- **Puertos libres:**

  | Puerto | Servicio |
  |---|---|
  | 3000 | API de M8 |
  | 3006 | API de M6 |
  | 5173 | Panel de M8 |
  | 5432 | Base de M8 (se puede cambiar, ver sección 2) |
  | 5672 y 15672 | RabbitMQ |
  | 6379 | Redis |
  | 1025 y 8025 | Mailpit |
  | 8081 | Keycloak |

- **Internet:** la primera vez, para descargar imágenes, dependencias y el código de M6.
  Después el sistema arranca sin red.

Para comprobar las versiones:

```powershell
docker compose version
git --version
node --version
```

---

## 2. Instalación

1. **Abrir Docker Desktop** y esperar a que indique *Engine running*.

2. **Clonar el repositorio** y entrar a la carpeta:

   ```powershell
   git clone https://github.com/FRRe-DS/2026-10-TPI.git
   cd 2026-10-TPI
   ```

3. **Crear el archivo de configuración.** Con la copia del ejemplo alcanza: el entorno
   local no necesita ningún secreto.

   ```powershell
   copy .env.example .env
   ```

   Si en la PC ya hay un Postgres usando el puerto 5432, abrir `.env` y cambiar
   `POSTGRES_PORT=5432` por `POSTGRES_PORT=5433`.

4. **Levantar el sistema y verificarlo** con una sola orden:

   ```powershell
   node integracion/m6-grupo12/verificar.mjs
   ```

   La primera vez tarda varios minutos. El script hace esto:

   - revisa la PC: Node, git, Docker, memoria, `.env`, puertos y fin de línea de los scripts;
   - clona el código de M6 del Grupo 12 en el commit probado;
   - construye y levanta los servicios: M8, M6, Keycloak, RabbitMQ, Redis, Postgres y Mailpit;
   - corre tres pruebas:
     - la demo de un viaje real con M6 (18 chequeos);
     - la prueba de todos los requerimientos funcionales de M8 (51 chequeos);
     - la carga de los datos de la presentación (17 chequeos).

   Tiene que terminar con:

   ```
   TODO OK: la PC está lista para presentar.
   ```

   Si algo falla, el resumen indica qué paso falló y qué hacer. La salida completa de cada
   paso queda en `integracion/m6-grupo12/.verificacion/`.

5. **Opcional:** correr también los tests del código (unitarios y de integración):

   ```powershell
   node integracion/m6-grupo12/verificar.mjs --completo
   ```

   Antes de los tests instala las dependencias (`npm ci`). Los tests de integración crean
   bases de datos temporales en Docker.

---

## 3. Servicios y direcciones

| Servicio | Dirección | Usuario / contraseña |
|---|---|---|
| Panel de operadores de M8 | http://localhost:5173 | No pide ingreso |
| API de M8 (Swagger) | http://localhost:3000/api/docs | Token (ver 4.1) |
| API de M6 del Grupo 12 (Swagger) | http://localhost:3006/docs | Token |
| Mailpit (correos enviados) | http://localhost:8025 | No pide ingreso |
| RabbitMQ (colas y mensajes) | http://localhost:15672 | guest / guest |
| Keycloak (identidad, hace de M1) | http://localhost:8081 | admin / ds2026 |

Comandos útiles:

```powershell
node integracion/m6-grupo12/levantar.mjs                   # levanta todo
node integracion/m6-grupo12/levantar.mjs estado            # estado de los contenedores
node integracion/m6-grupo12/levantar.mjs logs backend      # logs de M8 (o m6-backend, keycloak)
node integracion/m6-grupo12/levantar.mjs bajar             # detiene todo y conserva los datos
```

---

## 4. Pruebas manuales

Cada prueba indica qué hacer y qué resultado esperar. Todas se verificaron sobre el sistema
levantado con este repositorio.

### 4.1 Preparación

**Datos de prueba.** `verificar.mjs` ya los cargó. Para recargarlos:

```powershell
node integracion/m6-grupo12/preparar-presentacion.mjs
```

Los IDs generados se ven así:

```powershell
Get-Content integracion/m6-grupo12/.presentacion.json
```

| Campo | Qué es |
|---|---|
| `viajeCompleto` | Viaje real de cliente1 en M6, terminado |
| `comprobanteId` | Comprobante PDF de ese viaje |
| `reservaId` | Reserva informada por M9 |
| `tickets` | Tres tickets de soporte en distintos estados |
| `notificacionFallida` | Aviso que no se pudo entregar, para reintentar |
| `viajeSinContacto` | Viaje de un cliente que M8 no conoce (no es de cliente1) |

**Tokens.** Los emite el Keycloak del entorno. El siguiente comando copia el token al
portapapeles:

```powershell
node integracion/m6-grupo12/token.mjs operador1 | clip
```

| Cuenta | Rol | Uso |
|---|---|---|
| `cliente1` | CLIENTE | Pasajero. Su id es `c1e00000-0000-4000-8000-000000000001` |
| `conductor1` | CONDUCTOR | Conductor. Su id es `c0d00000-0000-4000-8000-000000000001` |
| `operador1` | OPERADOR | Operador de soporte |
| `M5`, `M6`, `M7`, `M9` | SERVICIO | Cuentas de servicio de otros módulos |

**Entrar en Swagger sin copiar tokens.** La barra de arriba de http://localhost:3000/api/docs tiene
botones para entrar como `cliente1`, `conductor1`, `operador1` o `M6`, y muestra la sesión activa.
Son tokens de desarrollo de M8, duran 1 hora y dejan de servir si se reinicia M8.

**Usar un token real de Keycloak en Swagger.** En http://localhost:3000/api/docs, botón **Authorize**: pegar
el token (sin la palabra `Bearer`), luego *Authorize* y *Close*. Para cambiar de cuenta, volver
a *Authorize*, *Logout* y pegar el nuevo token. Los tokens vencen a los 5 minutos: si una llamada
da 401, pedir uno nuevo.

**Idempotency-Key.** Varios POST piden el encabezado `Idempotency-Key`. Usar un valor nuevo en
cada prueba, por ejemplo `prueba-001`, `prueba-002`.

### 4.2 Seguridad y errores del contrato

| Prueba | Cómo | Resultado esperado |
|---|---|---|
| Estado del servicio | `GET /api/v1/health` | 200 |
| Sin token | `GET /api/v1/tickets` sin autorizar en Swagger | 401 |
| Método no definido | `DELETE /api/v1/tickets` con cualquier token (por ejemplo, con `curl.exe -i -X DELETE ...`) | 405, con el encabezado `Allow: GET, HEAD, POST` |
| Cliente sobre recurso ajeno | Con `cliente1`: `GET /api/v1/notificaciones` (es solo para operadores) | 403 |

Todos los errores tienen el formato `application/problem+json` (RFC 9457), con los campos
`type`, `title`, `status` y `detail`.

### 4.3 Viaje real con M6 (RF-8.1 y RF-8.8)

Esta prueba usa el M6 del Grupo 12 sin modificaciones. M6 publica los eventos del viaje en
RabbitMQ y M8 los consume.

1. Correr la demo paso a paso (Enter en cada paso):

   ```powershell
   node integracion/m6-grupo12/demo.mjs --pausado
   ```

2. Entre pasos, mirar:
   - **RabbitMQ** (http://localhost:15672): en *Exchanges*, `m6.events` recibe los mensajes
     `trip.*`; en *Queues*, la cola de M8 los consume.
   - **Mailpit** (http://localhost:8025): llegan los avisos de llegada del conductor, inicio y
     fin del viaje, para cliente1 y para conductor1.

3. Con `operador1` en Swagger: `GET /api/v1/notificaciones` con `referenciaId` = el id del
   viaje que muestra la demo.

**Resultado esperado:**
- la demo termina con `Resultado: 18 OK, 0 con error`;
- las notificaciones del viaje figuran como `ENVIADA`, con `tipoEvento` igual a
  `VIAJE_ARRIBO_CONDUCTOR`, `VIAJE_INICIADO` o `VIAJE_FINALIZADO`.

### 4.4 QR de un solo uso (RF-8.3)

1. **Generar el QR.** Con `cliente1`: `POST /api/v1/viajes/{viajeId}/qr`, con
   `viajeId` = `viaje-manual-001` (un viaje nuevo), una `Idempotency-Key` y este cuerpo:

   ```json
   { "clienteId": "c1e00000-0000-4000-8000-000000000001", "validezSegundos": 300 }
   ```

   Resultado: **201**, con `estado: "VIGENTE"`, el `token` del QR y la imagen PNG. Copiar el
   valor de `token`.

2. **Validarlo como M6.** Con la cuenta `M6`: `POST /api/v1/qr/validaciones`, con una
   `Idempotency-Key` y este cuerpo:

   ```json
   { "token": "<token copiado>", "viajeId": "viaje-manual-001" }
   ```

   Resultado: **200**, con la fecha de uso.

3. **Reusar el QR.** Repetir el paso 2 con otra `Idempotency-Key`. Resultado: **409**, con
   `type: "/errores/qr-usado"`.

4. **QR a nombre de otro cliente.** Repetir el paso 1 con `cliente1` y
   `"clienteId": "otro-cliente"`. Resultado: **403**.

5. **QR de un viaje ajeno.** Repetir el paso 1 con `cliente1`, pero con `viajeId` =
   `viajeSinContacto` de `.presentacion.json`. Resultado: **403**, porque M8 sabe que ese
   viaje es de otro usuario.

### 4.5 Comprobante PDF y reenvío (RF-8.4 y RF-8.5)

Todas las llamadas con `operador1`, usando `viajeCompleto` y `comprobanteId` de
`.presentacion.json`.

1. **Buscar el comprobante.** `GET /api/v1/comprobantes` con `viajeId` = `viajeCompleto`.
   Resultado: 200, un comprobante con `estado: "GENERADO"` y su `codigoComprobante`.
2. **Descargar el PDF.** `GET /api/v1/comprobantes/{comprobanteId}/pdf`. Resultado: 200, de
   tipo `application/pdf`; Swagger ofrece descargarlo.
3. **Reenviarlo.** `POST /api/v1/comprobantes/{comprobanteId}/reenvios`, con una
   `Idempotency-Key` y el cuerpo `{ "canal": "EMAIL" }`. Resultado: **202**, con
   `estado: "ENVIADA"`. En Mailpit llega el correo con el PDF adjunto.

También se puede hacer desde el panel, en la sección *Comprobantes PDF*.

### 4.6 Eventos de otros módulos: reservas de M9 (RF-8.2)

1. **Generar un id nuevo** para el evento (correr el comando dos veces, uno para `eventoId` y
   otro para `reservaId`):

   ```powershell
   [guid]::NewGuid()
   ```

2. **Informar la reserva.** Con la cuenta `M9`: `POST /api/v1/eventos` con este cuerpo:

   ```json
   {
     "eventoId": "<guid 1>",
     "ocurridoEn": "2026-12-03T10:00:00Z",
     "tipo": "RESERVA_CREADA",
     "origen": "M9",
     "reservaId": "<guid 2>",
     "destinatarios": [
       { "usuarioId": "c1e00000-0000-4000-8000-000000000001", "rol": "CLIENTE", "canalesPreferidos": ["EMAIL"] }
     ]
   }
   ```

   Resultado: **202**, con `eventoId` y `recibidoEn`.

3. **Idempotencia.** Enviar exactamente el mismo cuerpo otra vez. Resultado: 202 con el
   mismo `recibidoEn`, y no se envía un segundo correo.

4. **Verificar.** Con `operador1`: `GET /api/v1/notificaciones` con `referenciaId` = el
   `reservaId` y `tipoEvento` = `RESERVA_CREADA`. Resultado: una sola notificación `ENVIADA`.
   En Mailpit está el correo a `cliente1@ejemplo.test`.

M9 solo informó el id y el rol del cliente. M8 tomó el email de su propia agenda de
contactos, que se completó cuando cliente1 usó M8 con su token. Otros tipos para probar:
`RESERVA_CONFIRMADA` y `RESERVA_CANCELADA`.

### 4.7 Seguimiento y reintento de avisos (RF-8.6)

Con `operador1`, usando `notificacionFallida` de `.presentacion.json`:

1. **Ver el aviso.** `GET /api/v1/notificaciones/{notificacionId}`. Resultado: 200, con
   `estado: "FALLIDA"` y `ultimoError`: *"No existe un medio de entrega disponible: el
   destinatario no informó email ni teléfono."*
2. **Ver los intentos.** `GET /api/v1/notificaciones/{notificacionId}/intentos`. Resultado:
   200, con el intento 1, su canal y el error.
3. **Filtrar.** `GET /api/v1/notificaciones` con `estado` = `FALLIDA`: lista los avisos
   fallidos, y `totalElementos` es el total real. Un `tipoEvento` inválido (por ejemplo `X`)
   da 400.
4. **Reintento en vivo.** Correr:

   ```powershell
   node integracion/m6-grupo12/reintento-en-vivo.mjs
   ```

   M5 informa el email de ese cliente y el aviso se reintenta. Resultado: el aviso pasa a
   `ENVIADA` y llega el correo a Mailpit. El reintento también se puede hacer desde el panel,
   en *Notificaciones*, botón *Reintentar*, o con
   `POST /api/v1/notificaciones/{notificacionId}/reintentos`.

### 4.8 Tickets de soporte (RF-8.7)

1. **Crear un ticket.** Con `cliente1`: `POST /api/v1/tickets`, con una `Idempotency-Key` y
   este cuerpo:

   ```json
   {
     "referencia": { "tipo": "VIAJE", "id": "<viajeCompleto>" },
     "titulo": "Prueba manual",
     "descripcion": "Ticket creado desde la guía de pruebas"
   }
   ```

   Resultado: **201**, con `ticketId`, `codigoTicket` y `estado: "ABIERTO"`.

2. **Idempotencia.** Repetir el paso 1 con la misma `Idempotency-Key`. Resultado: el mismo
   `ticketId`, sin crear un ticket nuevo.

3. **Permisos.** Con `conductor1`: `GET /api/v1/tickets/{ticketId}`. Resultado: **403**, porque
   el ticket es de otro usuario. Con `cliente1`: `PATCH /api/v1/tickets/{ticketId}`. Resultado:
   **403**, porque solo el operador cambia estados.

4. **Cambios de estado.** Con `operador1`, `PATCH /api/v1/tickets/{ticketId}`, en este orden:

   | Cuerpo | Resultado esperado |
   |---|---|
   | `{ "estado": "EN_REVISION" }` | 200, EN_REVISION |
   | `{ "estado": "RESUELTO" }` | **422** `/errores/resolucion-requerida` (regla de negocio) |
   | `{ "estado": "RESUELTO", "resolucion": "Se revisó el viaje y se reintegró el importe." }` | 200, RESUELTO |
   | `{ "estado": "CERRADO" }` | 200, CERRADO |
   | `{ "estado": "NO_EXISTE" }` | 400 |

5. **Historial.** Con `operador1`: `GET /api/v1/tickets/{ticketId}/historial`. Resultado: las
   transiciones ABIERTO -> EN_REVISION -> RESUELTO -> CERRADO.

### 4.9 Panel de operadores (RNF-15)

Abrir http://localhost:5173. No pide ingreso: en el entorno local usa un token de
desarrollo de operador.

| Sección | Qué probar |
|---|---|
| Resumen General | Totales de tickets y notificaciones |
| Soporte & Tickets | Los tres tickets preparados; cambiar estado; pasar a RESUELTO sin resolución muestra el error 422 |
| Notificaciones | Filtrar por estado; el aviso FALLIDA con su motivo; botón *Reintentar* |
| Comprobantes PDF | Buscar por el id del viaje, descargar el PDF y reenviarlo (llega a Mailpit) |
| Verificación QR | Generar y validar un QR; el segundo uso es rechazado |
| Simulador Eventos | Enviar un evento de M5, M6, M7 o M9 a `POST /eventos` y ver el aviso en Mailpit |

---

## 5. Tests del código

Con `verificar.mjs --completo` (sección 2, paso 5), o a mano:

```powershell
npm ci
npm run build --workspace=@g10-m8/contracts
npm run prisma:generate
npm test                     # tests unitarios
npm run test:integration     # tests de integración con Testcontainers (requiere Docker)
```

---

## 6. Sin internet (el día de la presentación)

Una vez que el sistema se levantó con internet, arranca sin red: `levantar.mjs` detecta que
no hay conexión y usa las imágenes ya construidas.

Para ensayarlo:
1. cortar internet;
2. correr `node integracion/m6-grupo12/levantar.mjs bajar`;
3. correr `node integracion/m6-grupo12/verificar.mjs`;
4. tiene que terminar en `TODO OK`.

30 minutos antes de presentar, correr `node integracion/m6-grupo12/verificar.mjs`. Levanta
todo, lo prueba y deja datos de prueba nuevos.

El guion de la presentación y el reparto del coloquio están en
[`docs/PRESENTACION.md`](docs/PRESENTACION.md).

---

## 7. Problemas comunes

| Síntoma | Solución |
|---|---|
| "Motor de Docker no responde" | Abrir Docker Desktop y esperar a *Engine running* |
| "Puertos ocupados por otro programa: 5432" | Hay otro Postgres: poner `POSTGRES_PORT=5433` en `.env` |
| Otro puerto ocupado | Cerrar el programa que lo usa, o detener otros contenedores con `docker ps` y `docker stop <nombre>` |
| "Memoria para Docker" en rojo | Docker Desktop, *Settings > Resources*: 6 GB o más |
| "Fin de línea de los scripts" en rojo | Borrar la carpeta del repo y volver a clonar (el repo fuerza el formato correcto) |
| `node` no se reconoce | Instalar Node.js 22 LTS y abrir una terminal nueva |
| Swagger responde 401 | El token venció: pedir uno nuevo con `token.mjs` |
| La demo falla justo después de levantar | Esperar unos segundos y repetir: los servicios terminan de iniciar |
| Hace falta ver qué pasó | Ver `integracion/m6-grupo12/.verificacion/*.log` o `node integracion/m6-grupo12/levantar.mjs logs backend` |
