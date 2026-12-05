-- CreateTable: суточные счётчики запросов к поиску по адресу / выбору по карте (только числа)
CREATE TABLE "geo_user_quota" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "geo_user_quota_pkey" PRIMARY KEY ("userId","day","kind")
);

-- CreateIndex
CREATE INDEX "geo_user_quota_day_idx" ON "geo_user_quota"("day");

-- AddForeignKey
ALTER TABLE "geo_user_quota" ADD CONSTRAINT "geo_user_quota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
