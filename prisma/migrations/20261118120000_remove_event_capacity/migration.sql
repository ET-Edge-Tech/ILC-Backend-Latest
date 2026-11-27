-- Events no longer have a seat limit or a waitlist: everyone who says yes is confirmed.
UPDATE "bookings" SET "status" = 'CONFIRMED' WHERE "status" = 'WAITLIST';
ALTER TABLE "events" DROP COLUMN "capacity";
