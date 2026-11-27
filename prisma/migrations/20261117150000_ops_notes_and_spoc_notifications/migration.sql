-- CreateTable
CREATE TABLE "ops_notes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "occurred_on" DATE NOT NULL,
    "author_name" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ops_notes_user_id_occurred_on_idx" ON "ops_notes"("user_id", "occurred_on" DESC);

-- AddForeignKey
ALTER TABLE "ops_notes" ADD CONSTRAINT "ops_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A notification may now belong to a SPOC instead of a member.
ALTER TABLE "notifications" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "notifications" ADD COLUMN "spoc_id" UUID;

-- CreateIndex
CREATE INDEX "notifications_spoc_id_created_at_idx" ON "notifications"("spoc_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_spoc_id_fkey" FOREIGN KEY ("spoc_id") REFERENCES "spocs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly one owner: a member (user_id) or a SPOC (spoc_id), never both and never neither.
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_one_owner_check" CHECK (("user_id" IS NOT NULL) <> ("spoc_id" IS NOT NULL));
