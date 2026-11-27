-- CreateTable
CREATE TABLE "file_uploads" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "original_name" TEXT NOT NULL,
    "uploaded_by" TEXT NOT NULL,
    "uploader_role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "entity_type" TEXT,
    "entity_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attached_at" TIMESTAMP(3),

    CONSTRAINT "file_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "file_uploads_key_key" ON "file_uploads"("key");
CREATE INDEX "file_uploads_status_created_at_idx" ON "file_uploads"("status", "created_at");
CREATE INDEX "file_uploads_entity_type_entity_id_idx" ON "file_uploads"("entity_type", "entity_id");

-- AlterTable
ALTER TABLE "resources" ADD COLUMN "file_id" UUID, ADD COLUMN "video_id" UUID, ADD COLUMN "view_only" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "member_messages" ADD COLUMN "attachment_file_id" UUID;
