-- AlterTable
ALTER TABLE "announcements" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "resources" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "member_interests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "tag_key" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_interests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ops_reminders" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "spoc_id" UUID NOT NULL,
    "remind_on" DATE NOT NULL,
    "text" TEXT NOT NULL,
    "notified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_interests_tag_key_idx" ON "member_interests"("tag_key");

-- CreateIndex
CREATE UNIQUE INDEX "member_interests_user_id_tag_key_key" ON "member_interests"("user_id", "tag_key");

-- CreateIndex
CREATE INDEX "ops_reminders_remind_on_notified_at_idx" ON "ops_reminders"("remind_on", "notified_at");

-- CreateIndex
CREATE INDEX "ops_reminders_spoc_id_idx" ON "ops_reminders"("spoc_id");

-- AddForeignKey
ALTER TABLE "member_interests" ADD CONSTRAINT "member_interests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ops_reminders" ADD CONSTRAINT "ops_reminders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
