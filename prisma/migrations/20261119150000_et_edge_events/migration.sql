-- ET Edge events: an event type, the event's own website, and members' "I'm interested" requests.
-- Additions only: every existing event stays an ILC event.
CREATE TYPE "EventKind" AS ENUM ('ILC', 'ET_EDGE');
CREATE TYPE "InterestStatus" AS ENUM ('NEW', 'CONTACTED', 'DONE');

ALTER TABLE "events" ADD COLUMN "kind" "EventKind" NOT NULL DEFAULT 'ILC';
ALTER TABLE "events" ADD COLUMN "external_url" TEXT;

CREATE TABLE "et_edge_interests" (
  "id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "status" "InterestStatus" NOT NULL DEFAULT 'NEW',
  "handled_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "et_edge_interests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "et_edge_interests_event_id_user_id_key" ON "et_edge_interests"("event_id", "user_id");
CREATE INDEX "et_edge_interests_user_id_idx" ON "et_edge_interests"("user_id");
CREATE INDEX "et_edge_interests_status_idx" ON "et_edge_interests"("status");
ALTER TABLE "et_edge_interests" ADD CONSTRAINT "et_edge_interests_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "et_edge_interests" ADD CONSTRAINT "et_edge_interests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
