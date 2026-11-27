-- system_settings must always have exactly one row (id = true)
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_single_row" CHECK ("id" = true);
INSERT INTO "system_settings" ("id", "bulk_upload_hold_emails") VALUES (true, true) ON CONFLICT ("id") DO NOTHING;
