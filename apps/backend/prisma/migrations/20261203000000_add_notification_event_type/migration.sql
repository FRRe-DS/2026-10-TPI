-- Tipo de evento (TipoEvento del contrato) que originó cada notificación.
-- Permite filtrar GET /api/v1/notificaciones?tipoEvento=... y devolver tipoEvento.
-- Aditiva e idempotente: las notificaciones anteriores quedan con eventType NULL.
ALTER TABLE "NotificationLog" ADD COLUMN IF NOT EXISTS "eventType" TEXT;

CREATE INDEX IF NOT EXISTS "NotificationLog_eventType_idx" ON "NotificationLog"("eventType");
