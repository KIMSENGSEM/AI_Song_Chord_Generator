-- CreateEnum
CREATE TYPE "ExportFormat" AS ENUM ('PDF', 'PNG');

-- DropIndex
DROP INDEX "processing_jobs_status_created_at_idx";

-- AlterTable
ALTER TABLE "generated_pdfs" ADD COLUMN     "format" "ExportFormat" NOT NULL DEFAULT 'PDF',
ADD COLUMN     "page_number" INTEGER;

-- AlterTable
ALTER TABLE "processing_jobs" ADD COLUMN     "payload" JSONB,
ADD COLUMN     "result" JSONB,
ADD COLUMN     "run_after" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "processing_jobs_status_run_after_idx" ON "processing_jobs"("status", "run_after");

