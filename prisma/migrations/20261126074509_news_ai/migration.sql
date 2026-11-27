-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "ai_done_at" TIMESTAMP(3),
ADD COLUMN     "ai_summary" TEXT,
ADD COLUMN     "ai_tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "system_settings" ADD COLUMN     "news_ai_enabled" BOOLEAN NOT NULL DEFAULT true;
