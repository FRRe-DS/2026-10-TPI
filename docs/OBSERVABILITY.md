# Observabilidad de M8 con Grafana Cloud

La observabilidad es opcional y se ejecuta por separado. El backend y el muestreador del host envían OTLP/HTTP a un **OpenTelemetry Collector local**. El Collector pasa métricas, trazas y logs a un proxy Nginx en una red interna; solo el proxy tiene las credenciales y envía las señales a Grafana Cloud por **HTTPS con verificación de certificado**, sin seguir redirecciones. Usá un entorno de desarrollo aislado y solo datos sintéticos: las señales salen del equipo y se almacenan en el stack Cloud.

## 1. Inicio

Requisitos: Docker Engine **28.0 o posterior** (también si usás Docker Desktop) para el aislamiento del puerto en loopback, Docker Compose v2, acceso a un stack de Grafana Cloud y Python 3.8+ en el host para las estadísticas.

### Configurar las credenciales del proxy

En Grafana Cloud, abrí la configuración de ingesta **OpenTelemetry (OTLP)** del stack. Creá un token de una política de acceso limitada a **ese stack** y a los permisos `metrics:write`, `traces:write` y `logs:write`. Guardá la configuración en un archivo no versionado, idealmente **fuera del repositorio**, dentro de un directorio privado con permisos `0700`. El archivo necesita permiso de lectura para el usuario del proxy (UID 101); podés usar `0444` siempre dentro del directorio `0700`:

Pegá el bloque de **OpenTelemetry** de Grafana en el archivo privado. Usá `m8-backend` como nombre de servicio:

```sh
export OTEL_SERVICE_NAME="m8-backend"
export OTEL_EXPORTER_OTLP_ENDPOINT="https://otlp-gateway-<región>.grafana.net/otlp"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Basic%20<valor-de-Grafana>"
```

Copiá el endpoint y el header completos tal como los da tu stack. El proxy lee el archivo como texto, no lo ejecuta. Usa las tres variables `OTEL_EXPORTER_OTLP_*`; el nombre efectivo de servicio lo configura el backend, cuyo valor predeterminado es `m8-backend`. Si querés otro nombre, definí `OTEL_SERVICE_NAME` en el `.env` de la raíz y cambiá el filtro del dashboard.

Por defecto, Compose busca `observability/.env.grafana`. Git y el build de Docker excluyen ese archivo. Asegurate de que el usuario del proxy (UID 101) pueda leerlo sin darle permiso de lectura a todos. En Linux, podés otorgarle lectura con una ACL (`setfacl -m u:101:r observability/.env.grafana`). Si lo guardás en otro lugar, definí `M8_GRAFANA_ENV_FILE` con la ruta absoluta. No pongas las credenciales en el `.env` de la raíz ni uses `source` o `--env-file`: Compose monta el archivo de solo lectura únicamente en `grafana-egress`.

El formato anterior (`GRAFANA_CLOUD_OTLP_HOST`, `GRAFANA_CLOUD_INSTANCE_ID`, `GRAFANA_CLOUD_API_TOKEN`) sigue disponible, pero no lo mezcles con el bloque OTLP. Quien controla el daemon puede acceder al archivo: usá un motor local de confianza y revocá el token si queda expuesto.

Desde la raíz del repositorio:

```sh
# Una vez: compartir una red Docker entre dos proyectos Compose independientes.
docker network ls --filter name='^m8-observability$' --format '{{.Name}}' | grep -qx m8-observability \
  || docker network create m8-observability

# Si usás observability/.env.grafana, no hace falta exportar nada.
docker compose -p m8-observability -f observability/compose.yml up -d --wait
```

El Collector publica OTLP/gRPC en `127.0.0.1:4317` y OTLP/HTTP en `127.0.0.1:4318`, como el Compose del Grupo 7. Los puertos del host se pueden cambiar con `M8_OBS_OTLP_GRPC_PORT` y `M8_OBS_OTLP_HTTP_PORT`; el override anterior `M8_OTLP_HTTP_PORT` sigue funcionando si no definís `M8_OBS_OTLP_HTTP_PORT`. El overlay del backend sigue usando el puerto HTTP interno 4318.

Si migrás desde LGTM o corrés también el stack del Grupo 7, verificá que los puertos y la red no estén ocupados por otro stack antes de iniciar este. El Collector no monta el socket Docker ni sirve una UI local. La ingesta local no requiere autenticación; los pares de la red Docker compartida pueden acceder al receptor, así que conectá solo servicios de confianza.

El proxy `grafana-egress` (`nginx:1.30.0-alpine`) no publica puertos ni se conecta a la red de la app. Solo comparte con el Collector un puente interno dedicado y tiene otro puente para llegar a Cloud. Acepta únicamente `POST` en las rutas OTLP de métricas, trazas y logs. Valida las variables del archivo al arrancar sin mostrar sus valores. `--wait` comprueba que ambos contenedores están en ejecución, no que Cloud recibió datos; verificalo desde Explore luego de emitir señales.

### Importar el dashboard

En el portal de tu stack, entrá a **Dashboards → New → Import** y subí [`observability/grafana/dashboards/m8.json`](../observability/grafana/dashboards/m8.json). Para `DS_PROMETHEUS`, elegí el datasource **Prometheus del mismo stack**. Podés guardar **M8 · Operación** en una carpeta del equipo. No hay aprovisionamiento local.

### Conectar el backend

```sh
# Usá una copia de desarrollo, sin otra instancia de M8 (el Compose base fija nombres y puertos).
export COMPOSE_PROJECT_NAME=m8-demo
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d --build --wait
```

El Compose base sigue funcionando sin el Collector. El overlay conecta **solo el backend** a la red externa, conserva sus redes de aplicación y configura por defecto `OTEL_SDK_DISABLED=false`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://m8-otel-collector:4318` y `OTEL_SERVICE_NAME=m8-backend`. Conserva los overrides de esas tres variables y el `.env` normal de la app; no le pases el archivo de Cloud. No hace falta usar `host.docker.internal`. Si el backend corre **en el host**, usá `OTEL_SDK_DISABLED=false OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` al arrancarlo (o el puerto local elegido). Solo el valor literal `false` habilita el SDK; para apagarlo en el overlay, usá `OTEL_SDK_DISABLED=true` y recreá el backend.

El overlay fija `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`. Antes de migrar, revisá el shell y el `.env` de la app: quitá endpoints obsoletos (incluidos `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` y `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`) y overrides de protocolo o encabezados por señal (`OTEL_EXPORTER_OTLP_{METRICS,TRACES,LOGS}_{PROTOCOL,HEADERS}`), así como cualquier `OTEL_EXPORTER_OTLP_HEADERS` anterior. La ingesta local no requiere credenciales. El endpoint base no lleva `/v1/...`; si necesitás un override de endpoint por señal, usá la URL local **completa** terminada en `/v1/metrics`, `/v1/traces` o `/v1/logs`. Si cambiás `OTEL_SERVICE_NAME`, actualizá el campo **Servicio OTEL** del dashboard y los filtros de Tempo/Loki.

### Medir los contenedores desde el host

En otra terminal, desde la raíz (mismo nombre de proyecto):

```sh
python3 -B observability/docker_stats_otlp.py --project-name m8-demo
# Muestra única para una comprobación manual:
python3 -B observability/docker_stats_otlp.py --project-name m8-demo --once
# Pruebas unitarias:
python3 -B -m unittest discover -s observability -v
```

Si cambiaste el puerto OTLP publicado, agregá `--port <puerto>`. Si el proyecto se inició con otro archivo base, indicá `--compose-file <ruta>`. El script consulta `docker compose ps --all --format json` y llama a `docker stats --no-stream --format json` únicamente con los IDs de los contenedores **en ejecución de ese proyecto**. Sin contenedores en ejecución no ejecuta `docker stats`. No monta el socket ni habilita TCP del daemon; no ejecuta `docker inspect`. Usa el contexto activo de la CLI de Docker. Antes de correrlo, verificá con `docker context show` que seleccionaste tu motor local y que `DOCKER_HOST` o `DOCKER_CONTEXT` no apuntan a uno remoto. El usuario ya debe tener acceso al motor: no cambies permisos del socket.

Emite por OTLP/HTTP JSON a loopback: CPU (% de Docker, puede superar el 100 %), memoria (uso/límite en bytes), red (RX/TX acumulados en bytes, no tasas) y estado de Compose incluso de contenedores detenidos. No exporta IDs, etiquetas arbitrarias, configuración Docker ni logs de contenedores; solo nombre de contenedor, servicio y proyecto. Usá nombres sin datos sensibles. Los campos ausentes no se rellenan con ceros y los contenedores eliminados dejan de emitir (Prometheus puede mostrar la última muestra durante su ventana de búsqueda). Cada llamada a Docker tiene 10 s de timeout y OTLP tiene 3 s de timeout; si no hay Collector, se descarta la muestra sin cola ni reintentos y se sigue muestreando. La pausa es de 15 s por defecto; `Ctrl+C` detiene el proceso.

## 2. Consultas y significado de las tasas

[Grafana Cloud convierte métricas OTLP a Prometheus](https://grafana.com/docs/grafana-cloud/send-data/otlp/otlp-format-considerations/): promueve `service.name` al label `service_name`, normaliza los puntos a `_`, agrega `_total` a los contadores y traduce unidades como `s`, `By` y `%` a `_seconds`, `_bytes` y `_percent`. CPU usa `%` (no se divide por 100) y el código de estado no lleva unidad. Los histogramas explícitos se consultan por sus buckets clásicos.

| Instrumento OTLP | Serie Prometheus usada | Dimensiones |
| --- | --- | --- |
| `m8.http.requests` | `m8_http_requests_total` | `http_request_method`, `http_route`, `http_response_status_code`; 4xx y 5xx separados |
| `m8.http.duration` | `m8_http_duration_seconds_bucket` | mismas dimensiones, más `le`; p95 por ruta |
| `m8.notification.completed` | `m8_notification_completed_total` | `outcome=accepted/failed`, `retried=true/false` |
| `m8.qr.completed` | `m8_qr_completed_total` | `outcome=generated/failed` |
| `m8.rabbit.messages` | `m8_rabbit_messages_total` | `outcome=processed/retry/failed/malformed/requeued` |
| `m8.docker.container.*` | `m8_docker_container_cpu_percent`, `m8_docker_container_memory_usage_bytes`, `m8_docker_container_network_rx_bytes`, `m8_docker_container_network_tx_bytes`, `m8_docker_container_state` | `compose_project`, `compose_service`, `container_name` |

Las proporciones usan el incremento en el rango seleccionado. Con denominador cero no hay datos; si hay operaciones finalizadas pero ningún caso del numerador, el panel muestra 0 %. Una operación inicial crea la serie y no siempre cuenta como incremento observable: después de la primera exportación (normalmente ~60 s), repetí el escenario y esperá otro ciclo. Para verificar los nombres emitidos, después de ejecutar los escenarios abrí **Explore**, elegí el datasource Prometheus del stack y ejecutá en modo Código:

```promql
count by (__name__) ({__name__=~"m8_.*"})
```

- **Notificaciones:** solo envíos directos con resultado final persistido. Éxito = el proveedor aceptó el mensaje, no confirma recepción. Reintento = más de un intento SMTP dentro del envío directo, tanto si termina aceptado como fallido. Los reintentos manuales no crean un nuevo caso para estas tasas.
- **RabbitMQ:** sus entregas/reintentos se observan con trazas, logs y el contador de mensajería, pero **no** se incluyen en las dos tasas de notificaciones. El envío identificado por `eventId` queda `PENDING` mientras haya reintentos; si el proveedor acepta el mensaje se marca `SENT`, y si agota los reintentos se marca `FAILED`. Los resultados `retry`, `failed` y `malformed` reflejan la confirmación de publicación del broker, no una garantía de enrutamiento. No interpretes una entrega de Rabbit como una finalización.
- **QR:** cuentan las solicitudes válidas que alcanzan la lógica de generación y persistencia; las rechazadas por validación previa no cuentan para esta tasa. Si Prisma falla pero la generación responde correctamente con el respaldo en memoria, cuenta como éxito y emite la advertencia correlacionada `qr.persistence.fallback`.

## 3. Demostración reproducible, sin datos reales

Los comandos suponen puertos locales por defecto y un despliegue de demo recién levantado. Confirmá que SMTP apunta a Mailpit (`http://127.0.0.1:8025`) y no a un proveedor real. Después de cada escenario, abrí **Explore** en tu stack Cloud, seleccioná el datasource **Tempo** y buscá por **Trace ID**. Para correlacionar los logs en el datasource **Loki** del mismo stack, usá el mismo ID:

```logql
{service_name="m8-backend"} | trace_id = "<Trace ID>"
```

`trace_id` es un metadato estructurado, no parte del texto del log. Usá `| trace_id = "…"` para correlacionar, no `|= "<Trace ID>"` (que solo busca en el texto). Si tu stack tiene configurado el enlace de trazas a logs, también podés abrirlo desde el span. No pegues tokens QR/JWT, cuerpos, destinatarios reales ni credenciales en Grafana o en evidencia de la prueba; los IDs de traza y los nombres de operaciones son suficientes.

### QR y HTTP

```sh
trace_qr=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
printf 'Trace ID QR: %s\n' "$trace_qr"
curl -fsS --max-time 10 -o /dev/null -w 'HTTP %{http_code}\n' \
  -H 'Content-Type: application/json' -H 'X-Request-Id: demo-qr' \
  -H "traceparent: 00-$trace_qr-1234567890abcdef-01" \
  --data "{\"tripId\":\"demo-$trace_qr\",\"passengerId\":\"pasajero-demo\",\"ttlSeconds\":60}" \
  http://127.0.0.1:3000/api/v1/documents/qr/generate
# El cuerpo (token y QR) no se imprime; se espera HTTP 201.
```

Buscá la solicitud HTTP y su span hijo `m8.qr.generate`. Repetí con un Trace ID nuevo después del primer ciclo de exportación para observar el incremento. Para generar un 4xx sin sumar al denominador QR, enviá `{}` al mismo endpoint y confirmá el 400. El panel 5xx es independiente; no hace falta provocar un 5xx para comprobar que queda en cero con tráfico sano.

Para comprobar la tasa de envíos **directos** (se espera HTTP 201 y correo visible en Mailpit):

```sh
curl -fsS --max-time 10 -o /dev/null -w 'HTTP %{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data '{"channel":"EMAIL","recipient":"demo@example.invalid","subject":"Prueba local M8","content":"Mensaje sintético"}' \
  http://127.0.0.1:3000/api/v1/notifications/send
```

### RabbitMQ: envío, reintento y error correlacionado

En una terminal Bash, definí esta función. Usa el usuario local `guest` de la demo, el exchange y routing key predeterminados; no requiere el simulador ni un email real. Cada publicación usa IDs sintéticos nuevos y un padre W3C de prueba que no se exporta como span. Por eso Tempo puede indicar que falta el span padre; los spans de consumo y sus hijos deben compartir el Trace ID indicado.

```bash
publicar_demo() {
  python3 - <<'PY'
import base64, datetime, json, secrets, urllib.request, uuid

trace_id = secrets.token_hex(16)
now = datetime.datetime.now(datetime.timezone.utc).isoformat()
event = {
    'eventType': 'trip.completed', 'eventId': str(uuid.uuid4()),
    'timestamp': now, 'version': '1.0',
    'data': {'tripId': 'viaje-demo', 'passengerEmail': 'demo@example.invalid',
             'driverId': 'conductor-demo', 'totalFare': 1000, 'currency': 'ARS',
             'origin': 'origen-demo', 'destination': 'destino-demo', 'completedAt': now},
}
body = {
    'properties': {'headers': {'traceparent': f'00-{trace_id}-1234567890abcdef-01'}},
    'routing_key': 'trip.completed', 'payload': json.dumps(event), 'payload_encoding': 'string',
}
req = urllib.request.Request(
    'http://127.0.0.1:15672/api/exchanges/%2F/urban_mobility_events/publish',
    data=json.dumps(body).encode(),
    headers={'Content-Type': 'application/json',
             'Authorization': 'Basic ' + base64.b64encode(b'guest:guest').decode()},
)
with urllib.request.urlopen(req, timeout=5) as response:
    if not json.load(response).get('routed'):
        raise SystemExit('Sin ruta: comprobar que el backend declaró cola y exchange')
print(f'Trace ID Rabbit: {trace_id}')
PY
}

publicar_demo
```

1. Con Mailpit activo, buscá `rabbit.notification.consume`, `notification.send` y `notification.smtp.send` en Tempo, el log `rabbit.notification.processed` en Loki y el correo de prueba en Mailpit.
2. **Solo en tu demo**, ejecutá `docker compose -f docker-compose.yml -f docker-compose.observability.yml stop mailpit` y después `publicar_demo` para obtener otro Trace ID. Mantené Mailpit detenido para observar `rabbit.notification.retry_scheduled` y los errores `notification.delivery.failed` o `rabbit.notification.processing_failed`. Con los valores por defecto, los reintentos de cola esperan 30, 60 y 120 s sucesivamente. El envío queda `PENDING` entre intentos; dejá pasar al menos un reintento antes de consultar la traza. Mantené Mailpit detenido durante todo el backoff si querés ver `rabbit.notification.retries_exhausted` y el estado final `FAILED`. El panel de estado Docker debe mostrar Mailpit detenido y el panel de Rabbit su actividad, sin modificar las tasas de envíos directos.
3. Restaurá Mailpit con `docker compose -f docker-compose.yml -f docker-compose.observability.yml start mailpit`. Publicá un **evento nuevo** para verificar la recuperación; el anterior puede terminar en la cola `.failed`. Los logs de Loki deben permitir identificar el error con el mismo Trace ID de Tempo, sin incluir los datos del mensaje.

### Collector fuera de servicio

En la terminal original (con `M8_GRAFANA_ENV_FILE` definido solo si usás una ruta distinta de la predeterminada):

```sh
# -p explícito: COMPOSE_PROJECT_NAME=m8-demo selecciona la app, no observabilidad.
docker compose -p m8-observability -f observability/compose.yml stop collector
curl -fsS --max-time 5 -o /dev/null -w 'Salud HTTP %{http_code}\n' \
  http://127.0.0.1:3000/api/v1/health
# Repetí también el QR o envío local. El backend debe seguir respondiendo.
# El muestreador muestra un aviso acotado por ciclo y sigue ejecutándose.
docker compose -p m8-observability -f observability/compose.yml up -d --wait
```

El histórico ya recibido queda en Cloud según la retención del stack. Después de recuperar el Collector, repetí el tráfico: su cola es acotada y en memoria, y no se garantiza recuperar lo generado durante la caída. Para finalizar, detené el muestreador con `Ctrl+C` y usá `stop` sobre cada proyecto que levantaste. No elimines la red compartida si otro proyecto la usa.
