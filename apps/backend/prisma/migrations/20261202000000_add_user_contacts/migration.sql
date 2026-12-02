-- Agenda de contactos propia de M8: último email/teléfono informado para cada usuario.
CREATE TABLE IF NOT EXISTS "UserContact" (
    "userId" TEXT NOT NULL,
    "role" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserContact_pkey" PRIMARY KEY ("userId")
);
