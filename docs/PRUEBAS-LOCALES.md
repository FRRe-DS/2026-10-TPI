# Cómo probar M8 localmente (antes de integrar con otros módulos)

Guía para verificar, en una sola máquina, que M8 funciona de punta a punta. Sirve también como ensayo de la presentación final.

## 1. Requisitos

- Docker y Docker Compose.
- Node.js 22 o superior (sólo para los tests y el smoke test).
- Puertos libres: `3000`, `3001`, `5173`, `5432` (o el que definas en `POSTGRES_PORT`), `6379`, `5672`, `15672`, `1025`, `8025`.

> Si ya tenés un PostgreSQL local en `5432`, levantá el stack con `POSTGRES_PORT=5433`. El backend en contenedor no se ve afectado, porque se conecta a Postgres por la red interna de Docker.

## 2. Pruebas automáticas (sin Docker)

```bash
npm ci
npm run prisma:generate
npm run lint                # TypeScript del backend
npm test                    # backend (Jest) + frontend (node:test)
npm run build               # todos los workspaces
npm run test:integration    # opcional: Testcontainers (requiere Docker)
```

## 3. Levantar el stack completo

```bash
cp -n .env.example .env                     # sólo la primera vez
POSTGRES_PORT=5433 docker compose up -d --build
docker compose ps                           # todo en "healthy" (el frontend no tiene healthcheck)
```

| Servicio | URL |
| --- | --- |
| API M8 + Swagger | http://localhost:3000/api/v1/health · http://localhost:3000/api/docs |
| Dashboard de operadores (React) | http://localhost:5173 |
| Mailpit (emails enviados) | http://localhost:8025 |
| RabbitMQ Management (`guest`/`guest`) | http://localhost:15672 |
| Simulador M6 (API 2) | http://localhost:3001 |

## 4. Smoke test automático (API + RabbitMQ + Mailpit)

```bash
npm run smoke
```

Recorre RF-8.1 a RF-8.8 y termina con `Resultado: N PASS, 0 FAIL`. Cubre:

- **Salud y seguridad:** health, JWT por rol, 401 en formato RFC 9457.
- **QR (RF-8.3):** reemplazo con 409, viaje distinto con 422, rol incorrecto con 403, falta de `Idempotency-Key` con 400, consumo 200 con replay idempotente, reuso con 409 y token inexistente con 404.
- **Tickets (RF-8.7):** creación con autor tomado del JWT, idempotencia, 403 para OPERADOR, transiciones válidas e ilegales e historial.
- **Notificaciones (RF-8.1, RF-8.2, RF-8.6):** de viaje y de reserva, sin duplicados ante el mismo `eventoId`, con el email en Mailpit y los intentos registrados.
- **Comprobantes (RF-8.4, RF-8.5):** `PAGO_CAPTURADO` genera el comprobante, se descarga el PDF y se reenvía por email.
- **Consumo asíncrono (RF-8.8):** evento nativo `DriverArrived` de M6 publicado en `m6.events`, que M8 consume y registra para CLIENTE y CONDUCTOR. Si M8 no conoce el contacto de esos usuarios, el aviso queda `FALLIDA` con su motivo.
- **Agenda de contactos:** M5 informa el email del cliente y el conductor lo informa con su propio token. Después, M6 y M7 mandan solo `usuarioId` y `rol`, y los avisos y el comprobante salen igual al email conocido. Las cuentas de servicio usan los roles del realm de la cátedra (`solicitud-be`, `tarifas-be`).
- **Reintento con contacto conocido (RF-8.6):** una notificación `FALLIDA` por falta de email se reenvía cuando M8 ya conoce el contacto.

Para correrlo con tokens reales de Keycloak en vez del proveedor local, definí `M8_TOKEN_SERVICIO`, `M8_TOKEN_OPERADOR` y `M8_TOKEN_CLIENTE`.

## 5. Recorrido manual por la UI (http://localhost:5173)

1. **Overview:** se ve el estado de salud (Postgres y Redis activos) y el total de tickets.
2. **Tickets (RF-8.7):**
   1. Abrí "+ Nuevo", elegí *Reporta como* Cliente o Conductor y creá un ticket.
   2. Filtrá por estado y buscá por referencia. La consulta espera unos 350 ms después de que dejás de tipear.
   3. Abrí el detalle (con su historial) y usá "Gestionar" para la transición `ABIERTO → EN_REVISION → RESUELTO → CERRADO`. `RESUELTO` exige una resolución.
   4. Un ticket `CERRADO` tiene el botón deshabilitado.
3. **QR (RF-8.3):**
   1. Generá un QR y regeneralo: el anterior pasa a *REEMPLAZADO*.
   2. Validá el QR vigente: responde *Válido*.
   3. Validalo de nuevo: responde *Ya Usado (409)*.
   4. Probá *Cargar Token 404* y un TTL fuera de `30–3600`, que se rechaza sin llamar al backend.
4. **Documentos (RF-8.4, RF-8.5):** emití un comprobante, descargá el PDF y reenvialo. Después abrí Mailpit y verificá que el correo traiga el PDF adjunto.
5. **Notificaciones (RF-8.6):** filtrá por estado y reintentá una notificación `FALLIDA`.
6. **Simulador (RF-8.8):** emití eventos de M5, M6, M7 y M9 y seguí su entrega en la tabla.

## 6. Pruebas manuales por API

```bash
API=http://localhost:3000/api/v1
TOKEN=$(curl -s -X POST $API/auth/dev/token -H 'Content-Type: application/json' \
  -d '{"role":"SERVICIO","sub":"grupo-12"}' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).access_token))")

curl -s -X POST $API/viajes/550e8400-e29b-41d4-a716-446655440010/qr \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(node -e 'console.log(crypto.randomUUID())')" \
  -d '{"clienteId":"c1e00000-0000-4000-8000-000000000001","validezSegundos":300}'
```

Todos los endpoints se pueden ejecutar desde Swagger (http://localhost:3000/api/docs) con el botón *Authorize* y el token obtenido.

## 7. Integración con un módulo real (M6 del Grupo 12)

Para la entrega final, M8 se levanta junto con el M6 real del Grupo 12, con un Keycloak y un RabbitMQ compartidos y tokens reales:

```bash
node integracion/m6-grupo12/levantar.mjs   # clona M6, construye y levanta todo
node integracion/m6-grupo12/demo.mjs   # viaje completo: llegada, QR, inicio, fin y correos
```

La guía completa, con el diagrama, el paso a paso de la demo y los problemas comunes, está en [`integracion/m6-grupo12/README.md`](../integracion/m6-grupo12/README.md).

El guion de la presentación, con los datos de prueba (`preparar-presentacion.mjs`), el reintento en vivo y el mapa para el coloquio, está en [`docs/PRESENTACION.md`](PRESENTACION.md).

## 8. Apagar y limpiar

```bash
docker compose down            # conserva los datos (volúmenes)
docker compose down -v         # borra Postgres, Redis y RabbitMQ (arranque limpio)
```
