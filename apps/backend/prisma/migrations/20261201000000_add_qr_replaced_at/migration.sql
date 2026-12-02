ALTER TABLE "QrVerificationToken"
  ADD COLUMN IF NOT EXISTS "replacedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "QrVerificationToken_tripId_active_idx"
  ON "QrVerificationToken" ("tripId")
  WHERE "isUsed" = false AND "replacedAt" IS NULL;
