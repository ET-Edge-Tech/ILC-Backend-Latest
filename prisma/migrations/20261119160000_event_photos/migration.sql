-- Members' own photos from ILC events, approved by their relationship manager before they reach the gallery.
-- Additions only.
CREATE TYPE "PhotoStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "event_photos" (
  "id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "file_id" UUID NOT NULL,
  "status" "PhotoStatus" NOT NULL DEFAULT 'PENDING',
  "reject_reason" TEXT,
  "reviewed_by" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "glimpse_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_photos_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "event_photos_event_id_user_id_idx" ON "event_photos"("event_id", "user_id");
CREATE INDEX "event_photos_status_idx" ON "event_photos"("status");
ALTER TABLE "event_photos" ADD CONSTRAINT "event_photos_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_photos" ADD CONSTRAINT "event_photos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_photos" ADD CONSTRAINT "event_photos_glimpse_id_fkey" FOREIGN KEY ("glimpse_id") REFERENCES "glimpses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
