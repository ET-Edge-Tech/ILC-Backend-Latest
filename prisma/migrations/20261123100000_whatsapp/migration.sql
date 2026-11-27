-- Step 8: WhatsApp notices. A switch per member (on by default) and a record of each send. Additions only.
ALTER TABLE "users" ADD COLUMN "whatsapp_enabled" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "whatsapp_sends" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "template" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_sends_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "whatsapp_sends_user_id_template_created_at_idx" ON "whatsapp_sends"("user_id", "template", "created_at");

ALTER TABLE "whatsapp_sends" ADD CONSTRAINT "whatsapp_sends_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
