# Probá QR y notificaciones con k6

Estos scripts adaptan los [escenarios del Grupo 7](https://github.com/FRRe-DS/2026-07-TPI/tree/aad193682897c740e7e54c1ebcb297267fc61b5a/scripts/k6) a la API de M8. `qr.js` crea un QR para un viaje distinto en cada iteración y espera HTTP **201**. `notifications.js` envía una notificación por email con una clave de idempotencia nueva y espera HTTP **202** (aceptada para procesamiento, no entregada).

## Smoke con Docker Compose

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

Bajá únicamente el proyecto de prueba creado en esta terminal. `--volumes` elimina sus datos descartables.

```bash
dc down --volumes
```

Para ejecutar las pruebas unitarias de los scripts sin levantar el stack:

```bash
node --experimental-vm-modules --test scripts/k6/smoke.test.mjs
```
