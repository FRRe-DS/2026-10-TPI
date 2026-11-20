# Observabilidad local de M8

El stack de observabilidad se ejecuta por separado: **Grafana** consulta métricas en **Prometheus**, trazas en **Tempo** y logs en **Loki**. El Collector recibe las tres señales por OTLP/HTTP. Usá un entorno de desarrollo aislado y solo datos sintéticos; no conectes este stack a servicios de producción.

## 1. Inicio

Requisitos: Docker local (Engine en Linux o Docker Desktop en macOS), Compose v2 y Python 3.8+ en el host para las estadísticas. Desde la raíz del repositorio:

```sh
# Una vez: compartir una red Docker entre dos proyectos Compose independientes.
docker network ls --filter name='^m8-observability$' --format '{{.Name}}' | grep -qx m8-observability \
  || docker network create m8-observability

docker compose -p m8-observability -f observability/compose.yml up -d --wait --wait-timeout 120
```

Abrí [M8 · Operación local](http://127.0.0.1:3300/d/m8-observability/) (carpeta **M8**). No requiere iniciar la aplicación. Grafana permite consultas en Explore como Viewer sin credenciales, sin guardar cambios; **no** es una instalación multiusuario. Solo se publican Grafana (`127.0.0.1:3300`) y OTLP/HTTP (`127.0.0.1:4318`). Los pares Docker de la red compartida también pueden acceder a los puertos internos: conectá solo servicios locales de confianza. No es necesario exponer OTLP/gRPC, los puertos de almacenamiento ni el daemon.

El stack fija `grafana/otel-lgtm:0.11.11` por digest multi-arquitectura (amd64 y arm64). El [Dockerfile de esa versión](https://github.com/grafana/docker-otel-lgtm/blob/v0.11.11/docker/Dockerfile) sitúa el aprovisionamiento en `/otel-lgtm/grafana/conf/provisioning`; se monta un proveedor adicional de solo lectura (`ro,z` para permitir la lectura en hosts con SELinux), sin reemplazar los [datasources incluidos](https://github.com/grafana/docker-otel-lgtm/blob/v0.11.11/docker/grafana-datasources.yaml): `prometheus`, `tempo` y `loki`. La demo no define almacenamiento persistente: `stop`/`start` mantienen el contenedor, pero al recrearlo se pierde su historial. Si el puerto 3300 o 4318 está ocupado, definí `M8_GRAFANA_PORT` o `M8_OTLP_HTTP_PORT` antes de ejecutar este Compose. El alias Docker sigue usando el puerto interno 4318.

### Conectar el backend

```sh
# Usá una copia de desarrollo, sin otra instancia de M8 (el Compose base fija nombres y puertos).
export COMPOSE_PROJECT_NAME=m8-demo
export OTEL_SDK_DISABLED=false OTEL_EXPORTER_OTLP_ENDPOINT=http://m8-lgtm:4318
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d --build --wait
```

El Compose base no depende del stack. El overlay conecta **solo el backend** a la red externa, conserva sus redes de aplicación y configura `OTEL_SDK_DISABLED=false`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://m8-lgtm:4318` y `OTEL_SERVICE_NAME=m8-backend` por defecto. No hace falta usar `host.docker.internal`. Si el backend corre **en el host**, usá `OTEL_SDK_DISABLED=false OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` al arrancarlo (o el puerto local elegido). Solo el valor literal `false` habilita el SDK; para apagarlo en el overlay, usá `OTEL_SDK_DISABLED=true` y recreá el backend.

El protocolo predeterminado es `http/protobuf`. El endpoint base incluye `:4318` y no lleva `/v1/...`; para una señal específica se puede definir `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` u `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` con la URL **completa** terminada en `/v1/metrics`, `/v1/traces` o `/v1/logs`, respectivamente. Revisá que no haya overrides previos que desvíen la demo a otro destino. Si cambiás `OTEL_SERVICE_NAME`, actualizá el campo **Servicio OTEL** del dashboard y los filtros de Tempo/Loki.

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

El Collector del [tag fijado](https://github.com/grafana/docker-otel-lgtm/blob/v0.11.11/docker/otelcol-config.yaml) reenvía OTLP al receptor de Prometheus 3.6.0. Su estrategia por defecto, `UnderscoreEscapingWithSuffixes`, normaliza puntos a `_`, agrega `_total` a los contadores y traduce las unidades `s`, `By` y `%` a `_seconds`, `_bytes` y `_percent`, sin duplicar un sufijo presente. La unidad `1` agrega `_ratio`: CPU usa `%` (no se divide por 100) y el código de estado no lleva unidad. Los histogramas explícitos se consultan por sus buckets clásicos.

| Instrumento OTLP | Serie Prometheus usada | Dimensiones |
| --- | --- | --- |
| `m8.http.requests` | `m8_http_requests_total` | `http_request_method`, `http_route`, `http_response_status_code`; 4xx y 5xx separados |
| `m8.http.duration` | `m8_http_duration_seconds_bucket` | mismas dimensiones, más `le`; p95 por ruta |
| `m8.notification.completed` | `m8_notification_completed_total` | `outcome=accepted/failed`, `retried=true/false` |
| `m8.qr.completed` | `m8_qr_completed_total` | `outcome=generated/failed` |
| `m8.rabbit.messages` | `m8_rabbit_messages_total` | `outcome=processed/retry/failed/malformed/requeued` |
| `m8.docker.container.*` | `m8_docker_container_cpu_percent`, `m8_docker_container_memory_usage_bytes`, `m8_docker_container_network_rx_bytes`, `m8_docker_container_network_tx_bytes`, `m8_docker_container_state` | `compose_project`, `compose_service`, `container_name` |

Las proporciones usan el incremento en el rango seleccionado. Con denominador cero no hay datos; si hay operaciones finalizadas pero ningún caso del numerador, el panel muestra 0 %. Una operación inicial crea la serie y no siempre cuenta como incremento observable: después de la primera exportación (normalmente ~60 s), repetí el escenario y esperá otro ciclo. Para verificar los nombres emitidos, después de ejecutar los escenarios consultá el datasource en **Explore → Prometheus** o listá los nombres `m8_`:

```sh
curl -fsSG --max-time 10 \
  'http://127.0.0.1:3300/api/datasources/proxy/uid/prometheus/api/v1/label/__name__/values' \
  --data-urlencode 'match[]={__name__=~"m8_.*"}' | python3 -m json.tool
```

- **Notificaciones:** solo envíos directos con resultado final persistido. Éxito = el proveedor aceptó el mensaje, no confirma recepción. Reintento = más de un intento SMTP dentro del envío directo, tanto si termina aceptado como fallido. Los reintentos manuales no crean un nuevo caso para estas tasas.
- **RabbitMQ:** sus entregas/reintentos se observan con trazas, logs y el contador de mensajería, pero **no** se incluyen en las dos tasas de notificaciones. Una primera entrega puede insertar una fila `FAILED` con `eventId` único antes de agotar los reintentos; no hay una transición terminal durable sobre esa misma fila. Los resultados `retry`, `failed` y `malformed` reflejan la confirmación de publicación del broker, no una garantía de enrutamiento. No interpretes una entrega de Rabbit como una finalización, ni esperes que un reintento de demostración termine en éxito.
- **QR:** cuentan las solicitudes válidas que alcanzan la lógica de generación y persistencia; las rechazadas por validación previa no cuentan para esta tasa. Si Prisma falla pero la generación responde correctamente con el respaldo en memoria, cuenta como éxito y emite la advertencia correlacionada `qr.persistence.fallback`.

## 3. Demostración reproducible, sin datos reales

Los comandos suponen puertos locales por defecto y un despliegue de demo recién levantado. Confirmá que SMTP apunta a Mailpit (`http://127.0.0.1:8025`) y no a un proveedor real. Después de cada escenario, abrí **Explore → Tempo** y elegí **Trace ID** para buscar la traza indicada. En **Explore → Loki**, usá el mismo ID del comando en:

```logql
{service_name="m8-backend"} | trace_id = "<Trace ID>"
```

`trace_id` es un metadato estructurado, no parte del texto del log. Usá `| trace_id = "…"` para correlacionar, no `|= "<Trace ID>"` (que solo busca en el texto). Si consultás la API de Loki con `X-Loki-Response-Encoding-Flags: categorize-labels`, la respuesta lo devuelve en `data.result[].values[][2].structuredMetadata.trace_id`; sin ese encabezado aparece en `data.result[].stream.trace_id`.

En la vista de trazas también se puede usar el enlace a logs del span. No pegues tokens QR/JWT, cuerpos, destinatarios reales ni credenciales en Grafana o en evidencia de la prueba; los IDs de traza y los nombres de operaciones son suficientes.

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
2. **Solo en tu demo**, ejecutá `docker compose -f docker-compose.yml -f docker-compose.observability.yml stop mailpit` y después `publicar_demo` para obtener otro Trace ID. Mantené Mailpit detenido para observar `rabbit.notification.retry_scheduled` y los errores `notification.delivery.failed` o `rabbit.notification.processing_failed`. Con los valores por defecto, los reintentos de cola esperan 30 s; dejá pasar al menos un reintento antes de consultar la traza. Dejala correr hasta agotar los reintentos si querés ver `rabbit.notification.retries_exhausted`. El panel de estado Docker debe mostrar Mailpit detenido y el panel de Rabbit su actividad, sin modificar las tasas de envíos directos.
3. Restaurá Mailpit con `docker compose -f docker-compose.yml -f docker-compose.observability.yml start mailpit`. Publicá un **evento nuevo** para verificar la recuperación; el anterior puede terminar en la cola `.failed`. Los logs de Loki deben permitir identificar el error con el mismo Trace ID de Tempo, sin incluir los datos del mensaje.

### Collector y dashboard fuera de servicio

En la terminal original (o indicá el mismo nombre de proyecto que usaste para iniciar observabilidad):

```sh
# -p explícito: COMPOSE_PROJECT_NAME=m8-demo selecciona la app, no observabilidad.
docker compose -p m8-observability -f observability/compose.yml stop lgtm
curl -fsS --max-time 5 -o /dev/null -w 'Salud HTTP %{http_code}\n' \
  http://127.0.0.1:3000/api/v1/health
# Repetí también el QR o envío local. El backend debe seguir respondiendo.
# El muestreador muestra un aviso acotado por ciclo y sigue ejecutándose.
docker compose -p m8-observability -f observability/compose.yml up -d --wait --wait-timeout 120
```

Después de recuperar el stack, repetí el tráfico; no se garantiza recuperar la telemetría generada durante la caída. Para finalizar, detené el muestreador con `Ctrl+C` y usá `stop` sobre cada proyecto que levantaste. No elimines la red compartida si otro proyecto la usa.
