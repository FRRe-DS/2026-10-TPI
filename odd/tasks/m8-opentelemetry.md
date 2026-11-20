# M8 — Observabilidad con OpenTelemetry
Fuente: [FRRe-DS/2026-10-TPI#16](https://github.com/FRRe-DS/2026-10-TPI/issues/16). Entrega en rama local desde `develop`.

## Specs

- S1: «OpenTelemetry está integrado al backend NestJS y permite exportar métricas, trazas y logs.» «El endpoint OTLP se configura mediante variables de entorno y la observabilidad puede desactivarse.» «La aplicación funciona normalmente cuando el sistema de observabilidad está detenido o no está disponible.»
- S2: «Tasa de notificaciones exitosas: porcentaje de notificaciones cuyo envío fue aceptado exitosamente por el proveedor, respecto del total de notificaciones cuyo procesamiento finalizó.» «Tasa de reintentos de notificaciones: porcentaje de notificaciones finalizadas que necesitaron más de un intento de envío, independientemente de si finalmente se enviaron o fallaron.» «Los reintentos manuales deberán tener una regla de contabilización definida.» «Los mensajes duplicados o reprocesados mediante mecanismos de idempotencia no deben incrementar indebidamente las métricas funcionales.»
- S3: «Tasa de generación exitosa de QR: porcentaje de solicitudes válidas de generación de QR que finalizaron correctamente.» «Instrumentar la generación de QR desde `GenerateQrUseCase`, registrando resultados y errores durante la generación y persistencia.»
- S4: «Propagar el contexto de trazas en las operaciones HTTP y mensajes RabbitMQ cuando corresponda, manteniendo `X-Request-Id`.» «No registrar información sensible, como tokens QR, credenciales, JWT, datos personales o contenidos de notificaciones. Evitar identificadores únicos como etiquetas de métricas.» «La instrumentación respeta la arquitectura hexagonal y no introduce dependencias de OpenTelemetry en el dominio.»
- S5: «El stack local `grafana/otel-lgtm` puede ejecutarse mediante Docker Compose de forma independiente de la aplicación.» «El dashboard incluye solicitudes HTTP, errores y tiempos de respuesta.» «El dashboard permite visualizar el consumo de CPU y memoria de cada contenedor del módulo.» «Tráfico de red y estado de los contenedores, cuando estén disponibles.» «La recolección de estadísticas Docker debe configurarse de forma segura, evitando exponer innecesariamente el socket del daemon.»
- S6: «Se generan trazas que permiten seguir al menos un flujo de envío de notificaciones y otro de generación de QR.» «Los logs permiten identificar errores y relacionarlos con las trazas correspondientes.» «Se documenta cómo iniciar el stack, consultar el dashboard y reproducir los escenarios de prueba.» «La integración no expone información sensible ni afecta las pruebas existentes.»
- S7: «Crea una nueva rama desde develop para hacerlo, no hagas push».

## Tasks

- T1 [x] S1/S4 — SDK opt-in, OTLP, telemetría HTTP y correlación segura; prueba de tres señales y lint verdes — parent — `ef7d791`.
- T2 [x] S2/S4/S6 — tasas de envíos directos y telemetría operativa RabbitMQ; pruebas de confirmaciones/ACK/NACK y conservación de headers — worker — `290d4c5`.
- T3 [x] S3/S4/S6 — telemetría de generación QR; cuatro escenarios RED→GREEN y redacción Prisma validada — parent — `ef7d791`, `6dee37d`, `510169e`.
- T4 [x] S5/S6 — muestreo Docker (7 pruebas), dashboard LGTM y correlación sintética Loki/Tempo verificados — worker — `00788b0`, `cce4b31`, `7b494d7`.
- T5 [x] S1–S7 — pruebas unitarias, smoke OTLP, verificación independiente y entrega local — parent — este commit (pendientes de integración y revisión: T7/T8).
- T6 [dropped] S2 — tasas funcionales RabbitMQ; se preserva la lógica existente por decisión del usuario — parent — sin commit.
- T7 [blocked] S6 — suite Testcontainers; falla `globalSetup` antes de iniciar pruebas — entorno local — sin commit.
- T8 [blocked] S5 — revisión nativa del muestreador; `managed_assets_outdated` detiene antes de crear lineage — mantenimiento de herramienta — `00788b0`, `cce4b31`.

## Log

L1: Quiero que completes la issue https://github.com/FRRe-DS/2026-10-TPI/issues/16
  Crea una nueva rama desde develop para hacerlo, no hagas push

L2: El primer lote SMTP fallido crea una fila `FAILED` con `eventId` único antes de que RabbitMQ agote sus reintentos. Un envío aceptado en otro intento puede fallar al persistir. No se debe contar la primera fila como cierre ni contar publicaciones repetidas a la cola de fallos. Instrumentación operativa separada mientras se decide el alcance.

L3: El build backend pasó. El entorno Testcontainers falló en la inicialización de PostgreSQL (`Log stream ended and message "/.*Started.*/" was not received`); no ejecutó la suite de integración.

L4: «Mantener el comportamiento actual». Medir tasas de envío directo y observar RabbitMQ por separado; los reintentos manuales quedan fuera de las tasas para no volver a contar una finalización.

L5: Lint, build, 152 tests backend y 6 del muestreador verdes. Verificación independiente: resueltos los dos hallazgos sobre privacidad Prisma y compatibilidad Rabbit. LGTM no quedó saludable en el primer smoke. Diagnóstico aislado: SELinux bloqueaba la lectura de los montajes de Grafana; `ro,z` permitió estado healthy, dashboard con 12 paneles y OTLP HTTP 200. Candidato nativo `00788b0`: detenido por `managed_assets_outdated`, sin lineage. Slices locales HTTP/QR, notificaciones y Docker/stack.

L6: El smoke LGTM posterior al ajuste verificó dashboard, contadores HTTP/QR/notificaciones, histograma HTTP, memoria de contenedor y Tempo. CPU y estado tenían sufijo `_ratio`: las unidades corregidas (`%` para CPU, sin unidad para estado) permitieron consultar las series de CPU/estado, y también se verificaron RX/TX en Prometheus. Loki y Tempo devolvieron el mismo `trace_id` para un error QR sintético; Loki expone el ID como metadata, no en el cuerpo. No se ejecutaron los flujos reales de QR y RabbitMQ completos contra LGTM.

L7: Verificación independiente S5/S6: solo backend se conecta a la red de observabilidad, puertos publicados en loopback, montajes de solo lectura, sin socket Docker y dashboard coherente con las unidades. `docker compose config`, JSON de dashboard, 7 pruebas Python y `git diff --check` pasaron. El cambio de unidades también recibió `managed_assets_outdated` sin crear lineage; no se modificó la instalación de revisión. La rama se mantuvo local, sin push.

L8: Límites de revisión local: SDK/HTTP/QR y privacidad: `ef7d791`–`510169e`; instrumentación de notificaciones: `290d4c5`; muestreador Docker: `00788b0` y `cce4b31`; stack/dashboard/guía: `7b494d7`.
