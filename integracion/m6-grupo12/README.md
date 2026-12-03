# Integración M8 + M6 real (Grupo 12) en una sola máquina

Entorno para la entrega final, que pide M8 funcionando junto con al menos un módulo real.
Levanta nuestro M8 completo y el **M6 Gestión de Viajes del Grupo 12** (repo
`FRRe-DS/2026-12-TPI`), conectados de la misma forma que en el escenario del consorcio:

```
          ┌──────────────── Keycloak (M1) · realm ds-2026-realm · :8081 ────────────────┐
          │ tokens de cliente1 / conductor1 / operador1 y de las cuentas grupo-XX       │
          └───────────────┬────────────────────────────────────────┬───────────────────┘
                          │ JWKS                                    │ JWKS
   M5 (grupo-13) ──POST /trips──▶ ┌──────────┐  POST /qr/validaciones ┌──────────┐
   conductor ──arrived/start/───▶ │ M6  :3006│ ─────────────────────▶ │ M8  :3000│ ──▶ Mailpit :8025
               complete           │ (G12)    │  m6.events (trip.*)    │ (G10)    │
                                  └────┬─────┘ ──▶ RabbitMQ de M8 ──▶ └────┬─────┘
                                       │                                   │
                                  Postgres M6                         Postgres M8
                                  (privado)                            (privado)
```

- **Keycloak compartido.** Un único Keycloak con el realm del Grupo 12, porque cada Keycloak
  genera sus propias claves de firma y los tokens solo validan si ambos módulos confían en el
  mismo emisor. M8 valida con JWKS reales y no usa ningún atajo de demo (RNF-12).
- **Broker compartido.** M6 publica en el exchange `m6.events` de nuestro RabbitMQ y M8
  consume `trip.*`. No se levanta el RabbitMQ propio de M6.
- **Bases separadas.** Cada módulo tiene su base y ninguno lee la del otro. La base de M6 no se
  publica en el host.
- **Código de M6 sin cambios.** Se clona el repo del Grupo 12 en un commit probado y se
  construye con su propio Dockerfile.

## Requisitos

- Docker con Compose v2 (en Windows, Docker Desktop con motor WSL 2), `git` y Node 22.
- Puertos libres: 3000, 3006, 5173, 5432 (o 5433), 5672, 6379, 8025, 8081, 15672, 1025.
- Unos 4 GB de RAM para Docker (en Docker Desktop, 6 GB o más en *Settings → Resources*).

Todos los scripts son Node puro: los comandos son los mismos en Windows (PowerShell o cmd),
Linux y macOS, y se corren desde la raíz del repo.

## Verificar todo en una PC nueva

```bash
git clone https://github.com/FRRe-DS/2026-10-TPI.git && cd 2026-10-TPI
cp .env.example .env            # en Windows: copy .env.example .env
node integracion/m6-grupo12/verificar.mjs
```

Revisa los requisitos, levanta el entorno y corre `demo.mjs`, el smoke test y
`preparar-presentacion.mjs`. Termina en `TODO OK` o con la lista de lo que falló; la salida de
cada paso queda en `.verificacion/`. `--completo` suma los tests unitarios y de integración
(con `npm ci`); `--sin-levantar` usa el entorno ya levantado.

## Levantar

```bash
node integracion/m6-grupo12/levantar.mjs
```

Si ya tenés un Postgres local en 5432, poné `POSTGRES_PORT=5433` en el `.env` (también se
puede pasar como variable de entorno). En Linux y macOS, `integracion/m6-grupo12/levantar.sh`
es un atajo al mismo script.

El script:

1. Clona `FRRe-DS/2026-12-TPI` en `integracion/m6-grupo12/.m6-repo/`, que está en el
   `.gitignore`, y lo fija en el commit verificado `2dc7b57`. Para probar otro, usá
   `M6_REF=<commit>`. Sin internet usa lo ya descargado y no reconstruye las imágenes.
2. Toma el secreto de desarrollo de la cuenta `grupo-12` del realm de ese repo.
3. Construye y levanta M8 (backend y panel), M6, su base, Keycloak, RabbitMQ, Redis y Mailpit.
4. Le agrega al realm el claim estándar `email` en los tokens de persona (ver
   [Ajuste del realm](#ajuste-del-realm)).
5. Espera a que Keycloak, M8 y M6 respondan.

La primera vez tarda unos minutos por las imágenes y el build. Otros comandos:

```bash
node integracion/m6-grupo12/levantar.mjs estado            # contenedores
node integracion/m6-grupo12/levantar.mjs logs m6-backend   # logs de M6 (o backend, keycloak…)
node integracion/m6-grupo12/levantar.mjs bajar             # detiene todo y conserva los datos
```

## Scripts

| Script | Para qué |
|---|---|
| `verificar.mjs [--completo]` | Revisa la PC, levanta todo y corre todas las pruebas de la presentación |
| `levantar.mjs` | Levanta o baja el entorno integrado (`levantar.sh` es un atajo en Linux/macOS) |
| `demo.mjs [--pausado]` | Viaje completo con chequeos; `--pausado` espera Enter en cada paso |
| `preparar-presentacion.mjs` | Carga los datos de prueba de la presentación y guarda sus IDs en `.presentacion.json` |
| `limpiar.mjs` | Borra los datos de prueba de M8 y deja solo los de la presentación |
| `token.mjs <cuenta>` | Imprime un token real (cliente1, conductor1, operador1, M5, M6, M7, M9) para probar a mano en Swagger |
| `reintento-en-vivo.mjs` | RF-8.6: el aviso FALLIDO preparado pasa a ENVIADA cuando M5 informa el contacto |

El guion de la presentación está en [`docs/PRESENTACION.md`](../../docs/PRESENTACION.md).

## Demostración: un viaje completo

```bash
node integracion/m6-grupo12/demo.mjs
```

El guion recorre el ciclo de un viaje usando solo las APIs reales y tokens de Keycloak. Al
final verifica en M8 y en Mailpit que lleguen los avisos:

| Paso | Quién | Qué pasa | RF |
|---|---|---|---|
| 0 | Keycloak | Emite los tokens de cliente1, conductor1, operador1 y de M5 (`grupo-13`) | RNF-12 |
| 1 | Cliente y conductor | Usan M8 con su token y M8 recuerda su email en la agenda | RF-8.1 |
| 2 | M5 → M6 | `POST /api/v1/trips` crea el viaje (`PENDING_ARRIVAL`) | — |
| 3 | Conductor → M6 | `POST /trips/{id}/arrived`. M6 publica `DriverArrived` y M8 avisa a los dos | RF-8.1, RF-8.2 |
| 4 | Cliente → M8 | `POST /viajes/{id}/qr` genera el QR de un solo uso | RF-8.3 |
| 5 | Conductor → M6 → M8 | `POST /trips/{id}/start` con el QR: M6 lo valida en M8, inicia el viaje y M8 avisa | RF-8.3 |
| 6 | M6 → M8 | Reusar el mismo QR devuelve `409 /errores/qr-usado` | RF-8.3 |
| 7 | Conductor → M6 | `POST /trips/{id}/complete`. M6 publica `TripCompleted` y M8 avisa el fin | RF-8.1, RF-8.2 |
| 8 | Operador → M8 | Lista las notificaciones del viaje: 6 en estado `ENVIADA` y 6 correos en Mailpit | RF-8.6 |

Durante la presentación conviene tener abiertos:

- **Mailpit** (http://localhost:8025): los correos llegan en vivo.
- **RabbitMQ** (http://localhost:15672, `guest`/`guest`): exchange `m6.events` y la cola de M8.
- **Panel de M8** (http://localhost:5173): sigue entrando con el proveedor local de
  desarrollo, que convive con Keycloak solo en este entorno.
- **Swagger de M8** (http://localhost:3000/api/docs) y **de M6** (http://localhost:3006/docs)
  para mostrar los contratos.

El guion se puede correr varias veces: cada corrida crea un viaje nuevo. También se puede
correr después de `node scripts/smoke/m8-smoke.mjs`, que funciona igual sobre este entorno
(51/51).

### Tokens a mano

```bash
KC=http://localhost:8081/realms/ds-2026-realm/protocol/openid-connect/token
# Persona (cliente1 | conductor1 | operador1)
curl -s $KC -d grant_type=password -d client_id=m6-desarrollo \
  -d username=cliente1 -d password=cliente1-contrasena-de-desarrollo | jq -r .access_token
# Cuenta de servicio (el secreto está en .m6-repo/keycloak/realm-config/ds-2026-realm.json)
curl -s $KC -d grant_type=client_credentials -d client_id=grupo-13 -d client_secret=<secreto> | jq -r .access_token
```

Keycloak admin: http://localhost:8081 (`admin` / `ds2026`).

## Qué cambió en M8 para este escenario

Ninguno de estos cambios modifica el contrato de M8.

- **Tokens sin `aud`.** El realm `ds-2026-realm` no emite el claim `aud`. Con
  `AUTH_JWKS_URI`, M8 ahora acepta `AUTH_JWT_AUDIENCE` **o** una lista de clientes emisores
  admitidos (`AUTH_JWT_AUTHORIZED_PARTIES`, que se comparan con el claim `azp`). Si no hay
  ninguna de las dos, sigue rechazando todo (fail-closed).
- **Roles de servicio del realm.** `solicitud-be`, `viajes-be`, `tarifas-be` y `reservas-be`
  equivalen a `SERVICIO` (`AUTH_SERVICE_ROLE_ALIASES`). Esto ya estaba en la agenda de contactos.
- **Panel local con Keycloak.** El proveedor de tokens de desarrollo puede convivir con un
  JWKS externo solo si se pide explícitamente con `AUTH_DEV_TOKEN_PROVIDER_ALLOW_WITH_JWKS=true`.
  Firma con su propio emisor, nunca con el de Keycloak, y está bloqueado en producción.
- **Asuntos legibles.** Los avisos de llegada e inicio de viaje informados por M6 ahora tienen
  asuntos legibles.
- **Agenda de contactos.** Si un evento cambia el email de un usuario, el próximo token de ese
  usuario vuelve a guardarse, y un error de base ya no bloquea el reintento.

## Ajuste del realm

El realm del Grupo 12 no incluye el email en los tokens. `configurar-realm.sh` le agrega al
cliente `m6-desarrollo` el mapper estándar de OIDC `email`. Es idempotente y no toca roles,
clientes ni secretos. Hace falta porque:

- M5 informa el email del cliente leyéndolo de su JWT;
- la agenda de contactos de M8 recuerda el email del token del propio usuario, ya que M6 y M7
  informan solo `usuarioId` y `rol`.

**Para coordinar con el Grupo 12**, que administra el realm: conviene que agreguen ese mapper
en su `ds-2026-realm.json`. Así el ajuste deja de depender de este script.

## Problemas comunes

| Síntoma | Causa y solución |
|---|---|
| `port is already allocated` en 5432 | Ya hay un Postgres local: usá `POSTGRES_PORT=5433`. |
| `port is already allocated` en 5672 u 8081 | Está levantado el compose propio de M6 o de otro grupo: bajalo antes. |
| M8 responde 401 a tokens de Keycloak | Revisá `node integracion/m6-grupo12/levantar.mjs logs backend`. El `iss` del token tiene que ser `http://localhost:8081/realms/ds-2026-realm` y su `azp` tiene que estar en `AUTH_JWT_AUTHORIZED_PARTIES`. |
| `start` de M6 devuelve 502/503 | M6 no llega a M8: revisá que `tpi_m6_backend` esté en la red `microservices_net`. |
| No llegan correos | Mirá el estado y el error en `GET /api/v1/notificaciones?referenciaId=<viajeId>` con un token de operador. |
| `keycloak-config` terminó con error | `node integracion/m6-grupo12/levantar.mjs logs keycloak-config`. Volver a levantar lo reintenta. |
