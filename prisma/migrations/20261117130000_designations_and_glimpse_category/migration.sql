-- CreateTable
CREATE TABLE "designations" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "designations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "designations_name_key_key" ON "designations"("name_key");

-- Starter list
INSERT INTO "designations" ("id", "name", "name_key") VALUES
  (gen_random_uuid(), 'Chairman', 'chairman'),
  (gen_random_uuid(), 'Chief Executive Officer', 'chief executive officer'),
  (gen_random_uuid(), 'Managing Director', 'managing director'),
  (gen_random_uuid(), 'Founder', 'founder'),
  (gen_random_uuid(), 'Co-Founder', 'co-founder'),
  (gen_random_uuid(), 'President', 'president'),
  (gen_random_uuid(), 'Director', 'director'),
  (gen_random_uuid(), 'Partner', 'partner');

-- Titles already in use by members
INSERT INTO "designations" ("id", "name", "name_key")
SELECT DISTINCT ON (lower(regexp_replace(btrim("title"), '\s+', ' ', 'g')))
  gen_random_uuid(),
  regexp_replace(btrim("title"), '\s+', ' ', 'g'),
  lower(regexp_replace(btrim("title"), '\s+', ' ', 'g'))
FROM "users"
WHERE "title" IS NOT NULL AND btrim("title") <> ''
ON CONFLICT ("name_key") DO NOTHING;

-- AlterTable
ALTER TABLE "glimpses" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'General';
