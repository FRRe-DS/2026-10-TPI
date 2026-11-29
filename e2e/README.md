# Pruebas E2E de M8 — Equipo 10

La suite ejecuta la imagen del backend del repositorio junto con PostgreSQL, Redis, RabbitMQ y Mailpit. Usa viajes y destinatarios sintéticos; no levanta otros módulos, no publica puertos ni lee el archivo de entorno de desarrollo.

## Ejecutar y limpiar

Desde la raíz del repositorio, con Docker y Compose activos:

```sh
docker compose --project-name g10-m8-e2e-local --env-file e2e/compose.env -f e2e/docker-compose.yml up --build --abort-on-container-exit --exit-code-from e2e
docker compose --project-name g10-m8-e2e-local --env-file e2e/compose.env -f e2e/docker-compose.yml down --volumes
```

Ejecutar la limpieza aunque falle la suite. Usar un nombre de proyecto distinto para ejecuciones concurrentes.

- **QR:** exige 201 al emitir, 200 `valido:true` al validar y 409 con `/errores/qr-usado` al repetir la misma solicitud como una operación nueva.
- **Asignación:** publica dos veces el mismo evento. Exige dos ACK, ningún reintento ni fallo y un correo al destinatario previsto con el asunto del viaje. El seguimiento de M8 debe mostrar un solo envío `ENVIADA` con un intento `EXITO`.

## Regresiones controladas

Guardar el resultado de una ejecución limpia. En una copia descartable, permitir temporalmente el segundo uso del QR: debe fallar únicamente el escenario QR por no obtener el 409. En otra copia limpia, forzar dos envíos SMTP para la misma notificación de asignación: el segundo escenario debe detectar el correo extra aunque el seguimiento registre un solo envío. Limpiar el stack entre ejecuciones, descartar las alteraciones y volver a ejecutar la suite original. Los cambios temporales no deben formar parte del PR.
