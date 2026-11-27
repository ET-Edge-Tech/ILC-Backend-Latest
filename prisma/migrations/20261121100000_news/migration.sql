-- Step 7: business news from ET Insights, saves and comments. Additions only.
ALTER TABLE "system_settings" ADD COLUMN "news_full_text" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "news_synced_at" TIMESTAMP(3);

CREATE TABLE "news_articles" (
    "id" UUID NOT NULL,
    "wp_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "excerpt" TEXT,
    "content_html" TEXT,
    "image_url" TEXT,
    "source_url" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL,
    "modified_at" TIMESTAMP(3) NOT NULL,
    "industry_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "industry_names" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "themes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reading_minutes" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "news_articles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "news_saves" (
    "id" UUID NOT NULL,
    "article_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "news_saves_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "news_comments" (
    "id" UUID NOT NULL,
    "article_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "news_comments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "news_articles_wp_id_key" ON "news_articles"("wp_id");
CREATE INDEX "news_articles_published_at_idx" ON "news_articles"("published_at" DESC);
CREATE UNIQUE INDEX "news_saves_article_id_user_id_key" ON "news_saves"("article_id", "user_id");
CREATE INDEX "news_saves_user_id_idx" ON "news_saves"("user_id");
CREATE INDEX "news_comments_article_id_created_at_idx" ON "news_comments"("article_id", "created_at");

ALTER TABLE "news_saves" ADD CONSTRAINT "news_saves_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "news_saves" ADD CONSTRAINT "news_saves_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "news_comments" ADD CONSTRAINT "news_comments_article_id_fkey" FOREIGN KEY ("article_id") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "news_comments" ADD CONSTRAINT "news_comments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
