-- CreateTable
CREATE TABLE "WatchSession" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL DEFAULT 'any',
    "time" TEXT NOT NULL DEFAULT 'any',
    "artem" JSONB,
    "alexa" JSONB,
    "picks" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WatchSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WatchSession_code_key" ON "WatchSession"("code");

-- CreateIndex
CREATE INDEX "WatchSession_expiresAt_idx" ON "WatchSession"("expiresAt");

