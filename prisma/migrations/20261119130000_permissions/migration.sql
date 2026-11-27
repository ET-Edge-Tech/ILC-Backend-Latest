-- Per-person permissions and a "can sign in" switch (additions only: nothing existing is changed or removed).
ALTER TABLE "users" ADD COLUMN "can_sign_in" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "users" ADD COLUMN "permission_overrides" JSONB;
ALTER TABLE "spocs" ADD COLUMN "can_sign_in" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "spocs" ADD COLUMN "permission_overrides" JSONB;
