-- AlterTable
ALTER TABLE "events" ADD COLUMN     "agenda" JSONB NOT NULL DEFAULT '[]';
