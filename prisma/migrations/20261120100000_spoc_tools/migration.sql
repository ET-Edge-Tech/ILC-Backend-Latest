-- Step 6a: member facts copied from the form, and "My day" task state. Additions only.
CREATE TABLE "member_facts" (
    "user_id" UUID NOT NULL,
    "dob" DATE,
    "diet" TEXT,
    "restrictions" TEXT,
    "city" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "member_facts_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "spoc_task_states" (
    "id" UUID NOT NULL,
    "spoc_id" UUID NOT NULL,
    "task_key" TEXT NOT NULL,
    "snoozed_until" DATE,
    "done_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "spoc_task_states_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "spoc_task_states_spoc_id_task_key_key" ON "spoc_task_states"("spoc_id", "task_key");

ALTER TABLE "member_facts" ADD CONSTRAINT "member_facts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "spoc_task_states" ADD CONSTRAINT "spoc_task_states_spoc_id_fkey" FOREIGN KEY ("spoc_id") REFERENCES "spocs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
