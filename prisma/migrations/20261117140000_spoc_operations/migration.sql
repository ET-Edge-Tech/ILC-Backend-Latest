-- CreateTable
CREATE TABLE "member_ops" (
    "user_id" UUID NOT NULL,
    "tier" TEXT NOT NULL DEFAULT 'Metro Full',
    "city" TEXT,
    "last_touchpoint_date" DATE,
    "consecutive_missed" INTEGER NOT NULL DEFAULT 0,
    "video_status" TEXT NOT NULL DEFAULT 'Not Started',
    "article_status" TEXT NOT NULL DEFAULT 'Not Started',
    "book_status" TEXT NOT NULL DEFAULT 'Not Started',
    "renewal_status" TEXT NOT NULL DEFAULT 'Not Started',
    "wishlist_captured" BOOLEAN NOT NULL DEFAULT false,
    "first_intro_made" BOOLEAN NOT NULL DEFAULT false,
    "mid_year_checkin_done" BOOLEAN NOT NULL DEFAULT false,
    "book_entry_submitted" BOOLEAN NOT NULL DEFAULT false,
    "anniversary_acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "member_ops_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "ops_signal_resolutions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "signal_code" TEXT NOT NULL,
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_signal_resolutions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ops_signal_resolutions_user_id_signal_code_key" ON "ops_signal_resolutions"("user_id", "signal_code");

-- AddForeignKey
ALTER TABLE "member_ops" ADD CONSTRAINT "member_ops_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ops_signal_resolutions" ADD CONSTRAINT "ops_signal_resolutions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
