-- Step 9: the magazine (flip book) and each member's last page. Additions only.
CREATE TABLE "magazines" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "issue_month" DATE NOT NULL,
    "description" TEXT,
    "cover_url" TEXT,
    "file_id" UUID,
    "allow_download" BOOLEAN NOT NULL DEFAULT false,
    "published" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "magazines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "magazine_progress" (
    "magazine_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "page" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "magazine_progress_pkey" PRIMARY KEY ("magazine_id", "user_id")
);

CREATE INDEX "magazines_issue_month_idx" ON "magazines"("issue_month" DESC);

ALTER TABLE "magazine_progress" ADD CONSTRAINT "magazine_progress_magazine_id_fkey" FOREIGN KEY ("magazine_id") REFERENCES "magazines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "magazine_progress" ADD CONSTRAINT "magazine_progress_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
