-- AlterTable
ALTER TABLE "ticket_slas" ADD COLUMN     "warn_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "ticket_slas_warn_at_idx" ON "ticket_slas"("warn_at");
