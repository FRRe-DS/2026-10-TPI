# Pruebas de rendimiento con Grafana k6 (M8)

Suite simplificada para ejecutar los 4 niveles de carga (`50`, `100`, `500` y `1000` VUs) directamente contra los contenedores ya levantados de la aplicación y Keycloak, sin crear ni levantar contenedores adicionales.

## Prerrequisitos

1. Tener levantada la aplicación desde la raíz del repo:
   ```bash
   docker compose up
   ```
   *(Si se actualizó el código del backend para aceptar el rol `notificaciones-be`, reconstruí la imagen con `docker compose up --build`.)*
2. Tener Keycloak corriendo en `http://localhost:8080` con el realm `ds-2026-realm` y el cliente `grupo-10`.
3. Tener `k6` instalado en el `PATH`.

## Ejecución

Desde la raíz del repositorio:

```bash
# Verificar conectividad, token y los 4 pasos con 1 VU (1 iteración, sin informe)
python3 scripts/k6/run_suite.py --smoke

# Ejecutar la campaña completa (50 -> 100 -> 500 -> 1000 VUs)
python3 scripts/k6/run_suite.py
```

## Flujo por cada Virtual User (`mixed.js`)

Cada VU simula el recorrido completo en orden usando el token obtenido de Keycloak (renovado antes de cada nivel):

1. `POST /api/v1/viajes/{viajeId}/qr` — El pasajero solicita un QR para un viaje nuevo (`201`).
2. `POST /api/v1/qr/validaciones` — El conductor valida ese mismo QR (`200`, `valido: true`).
3. `POST /api/v1/notificaciones` — La app solicita una notificación por email al pasajero (`202`).
4. `GET /api/v1/notificaciones/{notificacionId}` — El pasajero consulta el estado final de esa notificación (`200`).

Luego espera **1 segundo** (`sleep(1)`) e inicia un nuevo viaje. Si falla algún paso, se saltean los pasos dependientes.

## Métricas registradas en el informe (`k6-report-<UTC>/report.json`)

- **Escenarios:** `A · Base` (50 VUs), `B · Intermedio` (100 VUs), `C · Alto` (500 VUs) y `D · Extremo` (1000 VUs), con perfil `10s` subida / `45s` meseta / `10s` bajada por nivel.
- **HTTP en meseta:** latencias (`avg`, `med`, `p90`, `p95`, `p99`, `max`), throughput (`attempted_per_second`, `successful_per_second`), `error_percent` y `delta_vs_50`.
- **Métricas del módulo M8:**
  1. `notification_success_rate_percent` — `notifications_successful / notifications_total * 100` (estado `ENVIADA`/`SENT`).
  2. `notification_retry_rate_percent` — `notifications_retried / notifications_total * 100` (`retryCount > 0` o `intentos > 1`).
  3. `qr_generation_success_rate_percent` — `qr_generated_successful / qr_generation_total * 100`.
- **Recursos de contenedores (`docker stats`):** CPU (%) y memoria (MiB y %) promedio/máxima de los contenedores activos de `docker-compose.yml` durante cada nivel.

## Pruebas unitarias de los scripts

```bash
node --experimental-vm-modules --test scripts/k6/smoke.test.mjs
python3 -B -m unittest discover -s scripts/k6 -v
```
