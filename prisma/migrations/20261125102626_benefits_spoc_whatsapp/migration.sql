-- AlterTable
ALTER TABLE "spocs" ADD COLUMN     "whatsapp_enabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "whatsapp_sends" ADD COLUMN     "spoc_id" UUID,
ALTER COLUMN "user_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "benefit_types" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "auto" TEXT,
    "per_tier" JSONB NOT NULL DEFAULT '{}',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "benefit_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benefit_uses" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "benefit_id" UUID NOT NULL,
    "used_on" DATE NOT NULL,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benefit_uses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "benefit_uses_user_id_used_on_idx" ON "benefit_uses"("user_id", "used_on");

-- CreateIndex
CREATE INDEX "whatsapp_sends_spoc_id_template_created_at_idx" ON "whatsapp_sends"("spoc_id", "template", "created_at");

-- AddForeignKey
ALTER TABLE "benefit_uses" ADD CONSTRAINT "benefit_uses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_uses" ADD CONSTRAINT "benefit_uses_benefit_id_fkey" FOREIGN KEY ("benefit_id") REFERENCES "benefit_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_sends" ADD CONSTRAINT "whatsapp_sends_spoc_id_fkey" FOREIGN KEY ("spoc_id") REFERENCES "spocs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
