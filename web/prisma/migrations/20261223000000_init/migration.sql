-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'UPLOADING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('AUDIO_ANALYSIS', 'PDF_GENERATION', 'IMAGE_OCR', 'PNG_EXPORT');

-- CreateEnum
CREATE TYPE "ChordQuality" AS ENUM ('MAJOR', 'MINOR', 'DOMINANT_7', 'MAJOR_7', 'MINOR_7', 'DIMINISHED', 'AUGMENTED', 'SUS2', 'SUS4', 'OTHER');

-- CreateEnum
CREATE TYPE "SongSection" AS ENUM ('INTRO', 'VERSE', 'PRE_CHORUS', 'CHORUS', 'BRIDGE', 'SOLO', 'OUTRO', 'OTHER');

-- CreateEnum
CREATE TYPE "SheetMode" AS ENUM ('CHORD_SHEET', 'NOTATION', 'IMAGE_IMPORT');

-- CreateEnum
CREATE TYPE "SheetSource" AS ENUM ('AUDIO_ANALYSIS', 'IMAGE_IMPORT', 'MANUAL');

-- CreateEnum
CREATE TYPE "PdfKind" AS ENUM ('CHORD_ONLY', 'NOTATION', 'ORIGINAL_IMAGE');

-- CreateEnum
CREATE TYPE "PageOrientation" AS ENUM ('PORTRAIT', 'LANDSCAPE');

-- CreateEnum
CREATE TYPE "SubscriptionPlan" AS ENUM ('FREE', 'PRO', 'TEAM');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELED');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "email_verified" TIMESTAMP(3),
    "image" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_accounts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telegram_users" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "username" TEXT,
    "first_name" TEXT,
    "last_name" TEXT,
    "photo_url" TEXT,
    "chat_id" BIGINT,
    "last_auth_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL DEFAULT 'FREE',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "monthly_quota" INTEGER NOT NULL DEFAULT 10,
    "used_this_period" INTEGER NOT NULL DEFAULT 0,
    "current_period_end" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "songs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "duration_ms" INTEGER,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "songs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "song_uploads" (
    "id" TEXT NOT NULL,
    "song_id" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "original_filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "checksum_sha256" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "song_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audio_analysis" (
    "id" TEXT NOT NULL,
    "song_id" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "engine_version" TEXT NOT NULL,
    "key_signature" TEXT,
    "key_confidence" DOUBLE PRECISION,
    "bpm" DOUBLE PRECISION,
    "time_signature" TEXT,
    "raw_result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audio_analysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detected_chords" (
    "id" TEXT NOT NULL,
    "analysis_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "symbol" TEXT NOT NULL,
    "root" TEXT NOT NULL,
    "quality" "ChordQuality" NOT NULL,
    "bass" TEXT,
    "start_ms" INTEGER NOT NULL,
    "end_ms" INTEGER NOT NULL,
    "confidence" DOUBLE PRECISION,
    "section" "SongSection",

    CONSTRAINT "detected_chords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chord_progressions" (
    "id" TEXT NOT NULL,
    "analysis_id" TEXT NOT NULL,
    "section" "SongSection" NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "start_ms" INTEGER NOT NULL,
    "end_ms" INTEGER NOT NULL,
    "chords" TEXT[],

    CONSTRAINT "chord_progressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chord_sheets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "song_id" TEXT,
    "analysis_id" TEXT,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "mode" "SheetMode" NOT NULL,
    "source" "SheetSource" NOT NULL,
    "key_signature" TEXT,
    "transpose" INTEGER NOT NULL DEFAULT 0,
    "bpm" DOUBLE PRECISION,
    "time_signature" TEXT,
    "orientation" "PageOrientation" NOT NULL DEFAULT 'PORTRAIT',
    "content" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chord_sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chord_sheet_pages" (
    "id" TEXT NOT NULL,
    "chord_sheet_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "layout" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chord_sheet_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chord_sheet_images" (
    "id" TEXT NOT NULL,
    "chord_sheet_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "is_original" BOOLEAN NOT NULL DEFAULT true,
    "ocr_result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chord_sheet_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generated_pdfs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "chord_sheet_id" TEXT NOT NULL,
    "kind" "PdfKind" NOT NULL,
    "orientation" "PageOrientation" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "page_count" INTEGER NOT NULL,
    "sheet_version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generated_pdfs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_jobs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "song_id" TEXT,
    "chord_sheet_id" TEXT,
    "queue_job_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "processing_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "favorites" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "song_id" TEXT,
    "chord_sheet_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "user_accounts_user_id_idx" ON "user_accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_provider_provider_account_id_key" ON "user_accounts"("provider", "provider_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_users_user_id_key" ON "telegram_users"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_users_telegram_id_key" ON "telegram_users"("telegram_id");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_user_id_key" ON "subscriptions"("user_id");

-- CreateIndex
CREATE INDEX "songs_user_id_created_at_idx" ON "songs"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "songs_user_id_title_idx" ON "songs"("user_id", "title");

-- CreateIndex
CREATE INDEX "songs_user_id_artist_idx" ON "songs"("user_id", "artist");

-- CreateIndex
CREATE UNIQUE INDEX "song_uploads_storage_key_key" ON "song_uploads"("storage_key");

-- CreateIndex
CREATE INDEX "song_uploads_song_id_idx" ON "song_uploads"("song_id");

-- CreateIndex
CREATE INDEX "audio_analysis_song_id_created_at_idx" ON "audio_analysis"("song_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "detected_chords_analysis_id_start_ms_idx" ON "detected_chords"("analysis_id", "start_ms");

-- CreateIndex
CREATE UNIQUE INDEX "detected_chords_analysis_id_position_key" ON "detected_chords"("analysis_id", "position");

-- CreateIndex
CREATE INDEX "chord_progressions_analysis_id_start_ms_idx" ON "chord_progressions"("analysis_id", "start_ms");

-- CreateIndex
CREATE INDEX "chord_sheets_user_id_updated_at_idx" ON "chord_sheets"("user_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "chord_sheets_user_id_title_idx" ON "chord_sheets"("user_id", "title");

-- CreateIndex
CREATE INDEX "chord_sheets_song_id_idx" ON "chord_sheets"("song_id");

-- CreateIndex
CREATE UNIQUE INDEX "chord_sheet_pages_chord_sheet_id_page_number_key" ON "chord_sheet_pages"("chord_sheet_id", "page_number");

-- CreateIndex
CREATE UNIQUE INDEX "chord_sheet_images_storage_key_key" ON "chord_sheet_images"("storage_key");

-- CreateIndex
CREATE INDEX "chord_sheet_images_chord_sheet_id_page_number_idx" ON "chord_sheet_images"("chord_sheet_id", "page_number");

-- CreateIndex
CREATE UNIQUE INDEX "generated_pdfs_storage_key_key" ON "generated_pdfs"("storage_key");

-- CreateIndex
CREATE INDEX "generated_pdfs_user_id_created_at_idx" ON "generated_pdfs"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "generated_pdfs_chord_sheet_id_idx" ON "generated_pdfs"("chord_sheet_id");

-- CreateIndex
CREATE INDEX "processing_jobs_user_id_status_idx" ON "processing_jobs"("user_id", "status");

-- CreateIndex
CREATE INDEX "processing_jobs_user_id_created_at_idx" ON "processing_jobs"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "processing_jobs_status_created_at_idx" ON "processing_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "favorites_user_id_created_at_idx" ON "favorites"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "favorites_user_id_song_id_key" ON "favorites"("user_id", "song_id");

-- CreateIndex
CREATE UNIQUE INDEX "favorites_user_id_chord_sheet_id_key" ON "favorites"("user_id", "chord_sheet_id");

-- AddForeignKey
ALTER TABLE "user_accounts" ADD CONSTRAINT "user_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_users" ADD CONSTRAINT "telegram_users_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "songs" ADD CONSTRAINT "songs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "song_uploads" ADD CONSTRAINT "song_uploads_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "songs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audio_analysis" ADD CONSTRAINT "audio_analysis_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "songs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detected_chords" ADD CONSTRAINT "detected_chords_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "audio_analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_progressions" ADD CONSTRAINT "chord_progressions_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "audio_analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_sheets" ADD CONSTRAINT "chord_sheets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_sheets" ADD CONSTRAINT "chord_sheets_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "songs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_sheets" ADD CONSTRAINT "chord_sheets_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "audio_analysis"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_sheet_pages" ADD CONSTRAINT "chord_sheet_pages_chord_sheet_id_fkey" FOREIGN KEY ("chord_sheet_id") REFERENCES "chord_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chord_sheet_images" ADD CONSTRAINT "chord_sheet_images_chord_sheet_id_fkey" FOREIGN KEY ("chord_sheet_id") REFERENCES "chord_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_pdfs" ADD CONSTRAINT "generated_pdfs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_pdfs" ADD CONSTRAINT "generated_pdfs_chord_sheet_id_fkey" FOREIGN KEY ("chord_sheet_id") REFERENCES "chord_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "songs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_chord_sheet_id_fkey" FOREIGN KEY ("chord_sheet_id") REFERENCES "chord_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_song_id_fkey" FOREIGN KEY ("song_id") REFERENCES "songs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_chord_sheet_id_fkey" FOREIGN KEY ("chord_sheet_id") REFERENCES "chord_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity rules Prisma cannot express
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_exactly_one_target"
  CHECK (num_nonnulls("song_id", "chord_sheet_id") = 1);
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_progress_range"
  CHECK ("progress" BETWEEN 0 AND 100);
