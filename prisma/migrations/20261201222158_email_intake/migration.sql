-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "EmailStatus" ADD VALUE 'DISCARDED';
ALTER TYPE "EmailStatus" ADD VALUE 'QUEUED';

-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "attachment_ids" UUID[] DEFAULT ARRAY[]::UUID[],
ADD COLUMN     "body_cut" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reviewed_at" TIMESTAMPTZ(3),
ADD COLUMN     "reviewed_by_id" UUID;

-- CreateIndex
CREATE INDEX "email_messages_from_address_created_at_idx" ON "email_messages"("from_address", "created_at");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
