-- CreateTable
CREATE TABLE "telegram_login_requests" (
    "id" TEXT NOT NULL,
    "start_token_hash" TEXT NOT NULL,
    "poll_secret_hash" TEXT NOT NULL,
    "telegram_id" BIGINT,
    "profile" JSONB,
    "confirmed_at" TIMESTAMP(3),
    "consumed_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "telegram_login_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "telegram_login_requests_start_token_hash_key" ON "telegram_login_requests"("start_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_login_requests_poll_secret_hash_key" ON "telegram_login_requests"("poll_secret_hash");

-- CreateIndex
CREATE INDEX "telegram_login_requests_expires_at_idx" ON "telegram_login_requests"("expires_at");
