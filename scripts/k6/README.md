# Probá QR y notificaciones con k6

Estos scripts adaptan los [escenarios del Grupo 7](https://github.com/FRRe-DS/2026-07-TPI/tree/aad193682897c740e7e54c1ebcb297267fc61b5a/scripts/k6) a la API de M8. `qr.js` crea un QR para un viaje distinto en cada iteración y espera HTTP **201**. `notifications.js` envía una notificación por email con una clave de idempotencia nueva y espera HTTP **202** (aceptada para procesamiento, no entregada).

## Probá el flujo combinado con `mixed.js`

Cada VU repite cuatro pasos para un viaje nuevo:

1. **CLIENTE** crea un QR de 30 segundos (`201`) y toma el token de la respuesta.
2. **SERVICIO** valida ese token una vez para el mismo viaje (`200`, `valido: true`).
3. **OPERADOR** solicita una notificación por email para ese viaje (`202`) y toma su ID.
4. **OPERADOR** consulta la notificación por ID (`200`) y verifica que corresponda al viaje.

Si falla un paso, el VU no hace los siguientes. Siempre espera un segundo antes de repetir. `journey_completed` mide qué proporción completó los cuatro pasos. Un `202` confirma aceptación, no entrega del correo.

Exportá `K6_SERVICE_TOKEN` (rol `SERVICIO`) y `K6_NOTIFICATION_TOKEN` (rol `OPERADOR`) sin el prefijo `Bearer`. Para los pasajeros hay dos opciones:

- **Un pasajero:** exportá `K6_QR_TOKEN` (rol `CLIENTE`) y `CLIENT_ID`, igual al `sub` del token. Todos los VUs comparten esa identidad de prueba.
- **Varios pasajeros:** cargá `K6_CLIENT_POOL` desde tu gestor de secretos. Es un JSON con esta forma: `[{"clientId":"pasajero-de-prueba","token":"<token de CLIENTE>"}]`. Cada VU conserva el mismo pasajero en sus iteraciones; si hay más VUs que pasajeros, se reutiliza el conjunto en orden. El pool reemplaza `CLIENT_ID` y `K6_QR_TOKEN`; en `run_suite.py` tiene un límite de 64 KiB.

En modo manual, usá tokens emitidos por un proveedor de identidad de prueba: el runner no crea ni revoca esas cuentas. Para crearlas automáticamente, usá el [modo Keycloak local](#corré-la-campaña-con-identidades-temporales-de-keycloak). No guardes los tokens en Git ni los pases como argumentos. Usá `BASE_URL` si tu API de prueba no está en `http://localhost:3000`.

**El script escribe datos reales en la base a la que apunta.** Usá una base de desarrollo descartable y solo Mailpit u otro SMTP de prueba. No lo corras contra producción ni un entorno compartido.

Desde la raíz del repo, corré k6 nativo:

```bash
# Smoke: 1 VU, 1 iteración
unset PERF_VUS
k6 run --vus 1 --iterations 1 scripts/k6/mixed.js

# Carga: perfil de subida, meseta y bajada
k6 run -e PERF_VUS=50 scripts/k6/mixed.js
```

## Simulá la campaña completa sin credenciales ni backend

Con Python 3 y k6 instalados, corré desde la raíz del repo:

```bash
python3 scripts/k6/run_suite.py --simulate  # Fuerza la simulación aunque haya credenciales cargadas
python3 scripts/k6/run_suite.py --smoke     # Una sola vuelta: 1 VU, 4 solicitudes, sin informe
```

Sin ninguna variable de identidad de `mixed.js`, `python3 scripts/k6/run_suite.py` también ejecuta la campaña simulada completa. k6 corre el flujo de cuatro pasos en **50 → 100 → 500 → 1000 VUs**, con **10 s de subida, 45 s de meseta y 10 s de bajada** por nivel (4 min 20 s de carga programada, más el arranque y el cierre de cada corrida).

Cada nivel usa su propia API en memoria en `127.0.0.1`, en un puerto efímero, con identidades descartables. Se ignoran `BASE_URL`, las credenciales y los ajustes de carga heredados. La API de control de k6 conserva su configuración local predeterminada (`localhost:6565`). La simulación no usa M8, Docker, Grafana ni SMTP, y no envía ningún correo.

Buscá **`k6-mixed-simulated-<UTC>-<sufijo>/report.json`** (`mode: "simulation"`). El informe se actualiza al terminar cada nivel e incluye p95, solicitudes/s y errores HTTP en meseta, viajes completos y deltas de p95, éxitos/s y error respecto de 50 VUs. También registra CPU media del proceso que aloja el simulador, RSS inicial y final en Linux, y los contadores de QR generados/validados y notificaciones aceptadas/consultadas. Los contadores abarcan todo el nivel. Si no se pudo medir un dato, queda en `null` y el informe queda `partial` si k6 terminó normalmente.

**No es un benchmark de M8:** CPU, memoria y latencia reflejan este equipo y la API simulada, sin base de datos, proveedor de identidad, expiración real de QR, mensajería ni entrega de correo. `complete` significa que se pudieron medir todos los indicadores, no que se cumplan objetivos de rendimiento.

## Corré la campaña con identidades temporales de Keycloak

Usá Keycloak **dedicado a pruebas** en `127.0.0.1:8080` y un M8 descartable con Mailpit en `127.0.0.1:3000`. Si alguno de esos puertos está ocupado, confirmá qué servicio lo usa antes de correr la suite. Desde la raíz, en Bash:

```bash
# Solo la primera vez: generá el secreto de bootstrap y guardalo en un gestor de secretos.
export K6_KEYCLOAK_ADMIN_SECRET="$(openssl rand -hex 32)"
KC_BOOTSTRAP_ADMIN_CLIENT_SECRET="$K6_KEYCLOAK_ADMIN_SECRET" \
  docker run -d --name m8-k6-keycloak -p 127.0.0.1:8080:8080 \
  -e KC_BOOTSTRAP_ADMIN_CLIENT_ID=m8-k6-bootstrap -e KC_BOOTSTRAP_ADMIN_CLIENT_SECRET \
  quay.io/keycloak/keycloak:26.8.1 start-dev

# Levantá una base nueva y publicá solo la API de M8 en loopback.
project="m8-k6-auth-$(date +%s)-$$"
dc() { docker compose --env-file /dev/null -p "$project" -f scripts/k6/compose.yml -f scripts/k6/compose.keycloak.yml "$@"; }
dc up -d --build --wait backend
curl --fail --silent --show-error -o /dev/null \
  http://127.0.0.1:8080/realms/master/.well-known/openid-configuration

python3 -B scripts/k6/run_suite.py --keycloak-smoke  # 1 VU, 1 recorrido, sin informe
python3 -B scripts/k6/run_suite.py --keycloak        # Smoke + 50, 100, 500 y 1000 VUs
unset K6_KEYCLOAK_ADMIN_SECRET
```

Si ya tenés el contenedor de pruebas, arrancalo con `docker start m8-k6-keycloak` si está detenido y cargá el secreto original como `K6_KEYCLOAK_ADMIN_SECRET`. No generes uno nuevo para un contenedor existente. Esperá que responda el discovery OIDC antes de correr k6. Usá **k6 v1.8.3**, la versión con la que se verificaron los cuatro niveles; v1.1.0 se cerró con un error interno durante la prueba de 500 VUs.

En cada corrida se crea un realm nuevo con dos usuarios (`CLIENTE`, `OPERADOR`) y una cuenta de servicio (`SERVICIO`). Keycloak emite los JWT antes de la carga; el login no forma parte de las métricas. Los VUs comparten las identidades y el runner intenta borrar el realm al salir. Los tokens y contraseñas no van al informe. Los dos modos apuntan a M8 en `127.0.0.1:3000` e ignoran `BASE_URL` y las credenciales manuales. Si falla el smoke, no empieza la carga. Sin telemetría configurada, el informe queda `partial` aunque se midan los cuatro niveles.

Esto prueba el flujo con JWT emitidos por Keycloak. **M8 todavía no valida su firma, emisor ni audiencia**, así que un smoke exitoso no verifica esas garantías de autenticación.

## Corré la campaña combinada contra M8 local y guardá los resultados

```bash
python3 scripts/k6/run_suite.py
```

Con las credenciales de prueba de M8 configuradas, el mismo comando corre `mixed.js` en cuatro procesos sucesivos: **50 → 100 → 500 → 1000 VUs**. No pasés VUs, iteraciones ni tiempos: cada nivel usa **10 s de subida, 45 s de meseta y 10 s de bajada**; se ignoran los ajustes de carga heredados. Si configuraste solo parte de las credenciales, el comando indica qué falta y no inicia la carga.

- Antes de correrlo, exportá `BASE_URL` explícitamente (por ejemplo, `http://127.0.0.1:3000`) y cargá las credenciales de `mixed.js` descriptas arriba. `BASE_URL` debe ser un origen HTTP(S) de loopback sin ruta ni credenciales; `localhost` se fija a `127.0.0.1`.
- Usá una API local aislada, una base descartable y Mailpit u otro SMTP de prueba. No uses un proxy o túnel local hacia producción o un entorno compartido ni dirijas la carga fuera de tu equipo.
- Para adjuntar CPU (%) y memoria (bytes) por contenedor, y ambos contadores de resultados de M8, configurá el [datasource de lectura](#sumá-evidencia-de-prometheus-o-grafana-cloud-al-informe) y etiquetas exclusivas de tu entorno de prueba (`K6_COMPOSE_PROJECT`, `K6_OTEL_SERVICE_NAME`). La consulta HTTPS opcional de telemetría es independiente de la carga. Con el datasource configurado, el runner espera 65 s tras cada nivel por la exportación.

El informe se guarda en **`k6-mixed-<UTC>-<sufijo>/report.json`** dentro del directorio actual, sin sobrescribir otra campaña. El JSON se actualiza de forma atómica al terminar cada nivel: registra la ventana UTC, intentos/s, éxitos/s, errores HTTP (%), latencia HTTP (promedio, mediana, p90, p95, p99) en meseta y el porcentaje de viajes completos en toda la corrida. Compará el p95, los éxitos/s y los puntos porcentuales de error contra 50 VUs (`delta_vs_50`) y leé esos cambios junto con CPU, memoria y los contadores para evaluar degradación. El informe no atribuye cuellos de botella ni exige sostener 1000 VUs sin degradación.

La salida es **0** con evidencia completa y **1** si falta alguna medición (`partial`) o si k6 no termina correctamente (`failed`, se detiene la campaña). Los datos faltantes no se reemplazan con ceros. Un nivel con 100 % de errores HTTP no detiene la campaña si k6 terminó normalmente. La configuración de carga inválida sale con **2** antes de crear el informe o enviar tráfico; `Ctrl+C` sale con **130** y conserva los niveles ya guardados.

## Corré k6 sin Docker

Sí: con k6 instalado en tu máquina y la API ya levantada, usá `k6 run scripts/k6/qr.js`, no `k6 script.sh`. k6 ejecuta el `.js`; si armás un `.sh` para lanzar el comando, corré ese archivo con `bash`. Para QR, exportá `ACCESS_TOKEN` (rol `CLIENTE`, sin `Bearer`) y `CLIENT_ID` (el `sub` del token). Para `notifications.js`, usá un token de `OPERADOR` y exportá `RECIPIENT_ID`.

```bash
k6 run scripts/k6/qr.js
# Informe de carga con Python 3 y k6 en PATH:
python3 scripts/k6/run.py qr 50 --report qr-50.json
```

El runner no levanta Docker ni la API. `BASE_URL` por defecto es `http://localhost:3000`; cambiala si tu API ya corre en otro puerto o dirección. **Usá una base de prueba, datos sintéticos y Mailpit u otro destino SMTP de prueba.** QR puede guardar datos y el escenario de notificaciones puede terminar en envíos de correo. No lances carga contra producción ni contra un entorno compartido.

Para comparar **50, 100, 500 y 1000 VUs**, corré el mismo escenario por separado, un nivel a la vez, con un nombre de informe nuevo en cada corrida. El runner también admite `notifications` en lugar de `qr`. Conserva el perfil de **10/45/10 s** (subida/meseta/bajada); los `PERF_*_SECONDS` de abajo lo ajustan. Si omitís `--report`, genera un nombre con timestamp UTC en el directorio actual; no sobrescribe informes existentes.

El JSON registra la ventana UTC, el nivel y las duraciones. En la terminal y el JSON vas a ver el total de solicitudes con inicio en meseta y con resultado registrado, los intentos/s y éxitos/s (ambos divididos por los segundos de meseta), el porcentaje de errores según el estado HTTP esperado y la latencia HTTP en ms (promedio, mediana, p90, p95, p99, incluidos los errores). Sin muestras, los valores no medidos quedan en `null`. Para notificaciones, un HTTP 202 mide aceptación de la solicitud, no entrega del correo.

### Sumá evidencia de Prometheus o Grafana Cloud al informe

Conectá la API al Collector y, para CPU y memoria de Compose, arrancá también [el exportador de recursos](../../docs/OBSERVABILITY.md#medir-los-contenedores-desde-el-host). Configurá las variables de entorno antes de correr `run.py`:

| Variable | Valor |
| --- | --- |
| `K6_PROMETHEUS_URL` | URL base HTTPS de la API Prometheus de confianza (incluí `/prometheus` si forma parte de la URL; no agregues `/api/v1/query_range`). |
| `K6_PROMETHEUS_USER`, `K6_PROMETHEUS_TOKEN` | Usuario del datasource y token **solo de lectura** (`metrics:read` en Grafana Cloud). Cargalos desde tu gestor de secretos, no en el comando ni en el repo; no uses el token del Collector ni `ACCESS_TOKEN`. |
| `K6_COMPOSE_PROJECT` | Nombre exacto del proyecto Compose para CPU (%) y memoria (bytes) por contenedor. Sin este dato, o si la API corre nativa sin ese exportador, no hay evidencia de recursos en el informe. |
| `K6_OTEL_SERVICE_NAME` | `service_name` del backend, por defecto `m8-backend`. Usá etiquetas que distingan tu entorno de prueba. |

Sin credenciales configuradas, el informe queda `partial` y el runner no espera ni hace consultas. Si las configurás, usa TLS, no sigue redirecciones y espera 65 s después de k6 por el ciclo de exportación (~60 s). El JSON guarda la CPU y la memoria durante la corrida, y los contadores **acumulados** de QR por `outcome` o de notificaciones por `outcome` y `retried`, hasta 65 s después. Son series separadas de k6, con timestamps Unix en segundos y cantidad de puntos observados/esperados en una grilla de 5 s. Los puntos pueden repetir la última muestra reciente: cobertura no significa una muestra nueva cada 5 s ni prueba que los cambios se deban a esta corrida. Ausencia de serie no es cero. Una primera operación puede recién crear la serie; consultá [qué cuenta cada instrumento](../../docs/OBSERVABILITY.md#2-consultas-y-significado-de-las-tasas), en particular la diferencia entre envíos directos y procesamiento por RabbitMQ.

## Probá contra el entorno de desarrollo

Con el backend y el Collector ya levantados según la [guía de observabilidad](../../docs/OBSERVABILITY.md#conectar-el-backend), usá `compose.dev.yml` para correr solo k6. El flujo es **k6 → backend → Collector → Grafana Cloud**: k6 muestra sus propios resultados en la terminal; lo que se exporta a Grafana es la telemetría del backend.

Desde la raíz del repo, usá el nombre de la red existente del backend, no la red del Collector. Si tu checkout se llama `2026-10-TPI` y usás el nombre de proyecto predeterminado, la red es `2026-10-tpi_m8_internal_net`. Si usaste `-p`, `COMPOSE_PROJECT_NAME` u otro nombre de carpeta, reemplazá el prefijo por el nombre real del proyecto (por ejemplo, `m8-demo_m8_internal_net`). k6 resuelve el alias `backend` dentro de esa red y apunta a `http://backend:3000`. No crea ni borra la red ni levanta el resto del stack.

```bash
export M8_DEV_NETWORK=2026-10-tpi_m8_internal_net
k6dev() { docker compose --env-file /dev/null -f scripts/k6/compose.dev.yml -p m8-k6-dev "$@"; }
k6dev build k6
```

**Antes de correr los POST:** QR puede guardar datos en la base de desarrollo y notificaciones puede terminar en un envío SMTP. Confirmá que la base sea de prueba y que SMTP apunte a Mailpit (u otro sumidero de prueba), no a un proveedor real. Usá datos sintéticos y arrancá con **1 VU y 1 iteración**. Para carga, preferí el [stack aislado](#smoke-aislado-con-docker-compose).

Definí `K6_QR_TOKEN` y `K6_NOTIFICATION_TOKEN` con tokens de prueba de ese entorno, sin el prefijo `Bearer`. Para QR, usá un token con rol `CLIENTE` y un `CLIENT_ID` que coincida con su `sub`; para notificaciones, usá un token con rol `OPERADOR` y un destinatario de prueba. Pasá cada token como `ACCESS_TOKEN`, no como credencial de Grafana:

```bash
export CLIENT_ID=k6-test-client RECIPIENT_ID=k6@example.invalid
ACCESS_TOKEN="$K6_QR_TOKEN" k6dev run --rm -T -e ACCESS_TOKEN -e CLIENT_ID \
  k6 run --vus 1 --iterations 1 qr.js
ACCESS_TOKEN="$K6_NOTIFICATION_TOKEN" k6dev run --rm -T -e ACCESS_TOKEN -e RECIPIENT_ID \
  k6 run --vus 1 --iterations 1 notifications.js
```

El runner se elimina al terminar (`--rm`); no hace falta bajar el entorno de desarrollo. En Grafana Explore, consultá [las métricas del backend](../../docs/OBSERVABILITY.md#2-consultas-y-significado-de-las-tasas), por ejemplo `m8_http_requests_total` por `http_route` (como `/api/v1/documents/qr/generate`), o seguí [el ejemplo de QR y HTTP](../../docs/OBSERVABILITY.md#qr-y-http) para correlacionar trazas y logs.

## Smoke aislado con Docker Compose

Desde la raíz del repositorio, en Bash y con `docker compose` que admita `up --wait`, levantá un proyecto descartable. El stack usa una red interna sin puertos publicados, una base nueva y Mailpit en lugar de un servidor de correo real. No uses credenciales reales ni apuntes las pruebas a producción o a un entorno compartido.

```bash
project="m8-k6-$(date +%s)-$$"
dc() { docker compose --env-file /dev/null -f scripts/k6/compose.yml -p "$project" "$@"; }
dc up -d --build --wait
dc build k6
```

Si modificás los scripts, repetí `dc build k6`: se copian a la imagen, no se montan desde tu máquina.

En la misma terminal, definí `K6_QR_TOKEN` y `K6_NOTIFICATION_TOKEN` con tokens de prueba de corta duración (sin el prefijo `Bearer`). El primero necesita el rol `CLIENTE` y su `sub` debe coincidir con `CLIENT_ID`; el segundo necesita el rol `OPERADOR`.

```bash
export CLIENT_ID=k6-test-client RECIPIENT_ID=k6@example.invalid
ACCESS_TOKEN="$K6_QR_TOKEN" dc run --rm --no-deps -e ACCESS_TOKEN -e CLIENT_ID \
  k6 run --vus 1 --iterations 1 qr.js
ACCESS_TOKEN="$K6_NOTIFICATION_TOKEN" dc run --rm --no-deps -e ACCESS_TOKEN -e RECIPIENT_ID \
  k6 run --vus 1 --iterations 1 notifications.js
```

Cada smoke debería terminar con un check exitoso. Para confirmar la entrega, buscá el asunto `k6 notification test` y el destinatario de prueba en Mailpit. Si todavía no aparece, esperá unos segundos y volvé a consultar.

```bash
dc exec -T backend node -e 'fetch("http://mailpit:8025/api/v1/messages").then(async r => { if (!r.ok) throw Error(`Mailpit HTTP ${r.status}`); const {messages} = await r.json(); console.log(messages.map(m => ({asunto: m.Subject, para: m.To.map(x => x.Address)}))); })'
```

## Carga y resultados

Sin `PERF_VUS`, se usa el modo smoke y k6 falla si no pasan todos los checks. Con `PERF_VUS=50`, `100`, `500` o `1000`, se activa el perfil de carga: **10 s de subida, 45 s de meseta y 10 s de bajada**. Para una prueba corta de 50 VUs:

```bash
export PERF_VUS=50 PERF_RAMP_UP_SECONDS=1 PERF_STEADY_SECONDS=3 PERF_RAMP_DOWN_SECONDS=1
perfil=(-e PERF_VUS -e PERF_RAMP_UP_SECONDS -e PERF_STEADY_SECONDS -e PERF_RAMP_DOWN_SECONDS)
ACCESS_TOKEN="$K6_QR_TOKEN" dc run --rm --no-deps -e ACCESS_TOKEN -e CLIENT_ID "${perfil[@]}" k6 run qr.js
ACCESS_TOKEN="$K6_NOTIFICATION_TOKEN" dc run --rm --no-deps -e ACCESS_TOKEN -e RECIPIENT_ID "${perfil[@]}" k6 run notifications.js
```

Los tres tiempos aceptan enteros positivos en segundos. En carga, cada solicitud tiene un timeout de 10 s y no hay umbrales de aprobación: revisá el resumen aunque k6 termine con código cero.

| Métrica | Cómo leerla |
| --- | --- |
| `plateau_requests` | Total de solicitudes iniciadas en la meseta. Dividilo por los segundos de meseta para estimar solicitudes/s en esa etapa; el `/s` de k6 usa la duración de la corrida completa. |
| `plateau_errors` | Proporción de solicitudes de la meseta que no obtuvieron el estado esperado. |
| `plateau_latency` | Duración HTTP de las solicitudes de la meseta, incluidos errores; mirá p95/p99 en el resumen. En notificaciones mide la aceptación, no la entrega de correo. |

`BASE_URL` vale `http://backend:3000` en Compose y `http://localhost:3000` si ejecutás k6 directamente. Si definís `RETRY_RECIPIENT_ID` y lo pasás con `-e RETRY_RECIPIENT_ID`, `notifications.js` usa ese destinatario cada diez iteraciones. Eso cambia el destinatario, pero **no provoca ni verifica reintentos**.

### Corrida de referencia local

Con k6 v1.8.3 y el perfil completo de **50 VUs (10/45/10 s)** en Docker Compose aislado:

| Escenario | Solicitudes en meseta | Errores en meseta | p95 HTTP en meseta |
| --- | ---: | ---: | ---: |
| QR | 2132 | 0 | 111,79 ms |
| Notificaciones | 2143 | 0 | 52,72 ms |

Los dos smokes también pasaron y Mailpit recibió el correo de prueba. El perfil de carga solo valida la respuesta HTTP: no verifica la entrega de cada mensaje. No se ejecutaron los perfiles de 100, 500 ni 1000 VUs.

## Cierre

En el modo aislado, bajá únicamente el proyecto de prueba creado en esta terminal. `--volumes` elimina sus datos descartables.

```bash
dc down --volumes
```

Para ejecutar las pruebas unitarias de los scripts sin levantar el stack:

```bash
node --experimental-vm-modules --test scripts/k6/smoke.test.mjs
python3 -B -m unittest discover -s scripts/k6 -v
```
