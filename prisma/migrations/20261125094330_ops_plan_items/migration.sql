-- CreateTable
CREATE TABLE "ops_plan_items" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "text" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ops_plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ops_plan_items_user_id_due_on_idx" ON "ops_plan_items"("user_id", "due_on");

-- AddForeignKey
ALTER TABLE "ops_plan_items" ADD CONSTRAINT "ops_plan_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
