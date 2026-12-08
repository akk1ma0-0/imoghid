-- CreateTable
CREATE TABLE "geo_cache" (
    "block" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "payload" JSONB,
    "sourceDate" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "geo_cache_pkey" PRIMARY KEY ("block","key")
);

-- CreateTable
CREATE TABLE "geo_host_state" (
    "host" TEXT NOT NULL,
    "nextSlotAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blockedUntil" TIMESTAMP(3),

    CONSTRAINT "geo_host_state_pkey" PRIMARY KEY ("host")
);

-- CreateIndex
CREATE INDEX "geo_cache_expiresAt_idx" ON "geo_cache"("expiresAt");
