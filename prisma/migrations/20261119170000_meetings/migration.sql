-- Step 5: personal calendar link, event meeting windows, 15-minute member meetings. Additions only.
CREATE TYPE "MeetingStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'RESCHEDULED');

ALTER TABLE "events" ADD COLUMN "end_time" TIME,
ADD COLUMN "meetings_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "meeting_places" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "users" ADD COLUMN "calendar_token" TEXT,
ADD COLUMN "meetings_hidden" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "users_calendar_token_key" ON "users"("calendar_token");

CREATE TABLE "meetings" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "requester_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "slot_start" TIMESTAMP(3) NOT NULL,
    "place" TEXT NOT NULL,
    "note" TEXT,
    "status" "MeetingStatus" NOT NULL DEFAULT 'PENDING',
    "replaced_by" UUID,
    "reminded_at" TIMESTAMP(3),
    "responded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "meetings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "meeting_slots" (
    "id" UUID NOT NULL,
    "meeting_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "slot_start" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "meeting_slots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "meetings_event_id_idx" ON "meetings"("event_id");
CREATE INDEX "meetings_requester_id_idx" ON "meetings"("requester_id");
CREATE INDEX "meetings_recipient_id_idx" ON "meetings"("recipient_id");
CREATE INDEX "meetings_status_slot_start_idx" ON "meetings"("status", "slot_start");
CREATE UNIQUE INDEX "meeting_slots_user_id_event_id_slot_start_key" ON "meeting_slots"("user_id", "event_id", "slot_start");
CREATE INDEX "meeting_slots_meeting_id_idx" ON "meeting_slots"("meeting_id");

ALTER TABLE "meetings" ADD CONSTRAINT "meetings_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meeting_slots" ADD CONSTRAINT "meeting_slots_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meeting_slots" ADD CONSTRAINT "meeting_slots_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meeting_slots" ADD CONSTRAINT "meeting_slots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
