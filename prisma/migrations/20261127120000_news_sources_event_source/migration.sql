-- DropIndex
DROP INDEX "news_articles_wp_id_key";
-- AlterTable
ALTER TABLE "events" ADD COLUMN     "source_key" TEXT;
-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'etinsights';
-- AlterTable
ALTER TABLE "system_settings" ADD COLUMN     "news_cio_synced_at" TIMESTAMP(3);
-- CreateIndex
CREATE UNIQUE INDEX "events_source_key_key" ON "events"("source_key");
-- CreateIndex
CREATE UNIQUE INDEX "news_articles_source_wp_id_key" ON "news_articles"("source", "wp_id");
