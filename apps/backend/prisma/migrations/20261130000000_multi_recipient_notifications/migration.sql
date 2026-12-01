-- AlterTable: agregar identidad independiente del destinatario preservando datos existentes
ALTER TABLE "NotificationLog" ADD COLUMN IF NOT EXISTS "recipientUserId" TEXT;

-- Backfill seguro para registros previos asociados a un evento
UPDATE "NotificationLog"
SET "recipientUserId" = "recipient"
WHERE "eventId" IS NOT NULL
  AND "recipientUserId" IS NULL;

-- Reemplazar unicidad simple por unicidad compuesta (eventId, recipientUserId)
DROP INDEX IF EXISTS "NotificationLog_eventId_key";

CREATE UNIQUE INDEX IF NOT EXISTS "NotificationLog_eventId_recipientUserId_key"
  ON "NotificationLog"("eventId", "recipientUserId");

CREATE INDEX IF NOT EXISTS "NotificationLog_recipientUserId_idx"
  ON "NotificationLog"("recipientUserId");

-- CreateTable: idempotencia persistente del evento completo compartida entre REST y RabbitMQ
CREATE TABLE IF NOT EXISTS "ProcessedEvent" (
    "eventId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("eventId")
);
