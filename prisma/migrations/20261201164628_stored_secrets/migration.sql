-- CreateTable
CREATE TABLE "stored_secrets" (
    "name" TEXT NOT NULL,
    "value_encrypted" TEXT NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stored_secrets_pkey" PRIMARY KEY ("name")
);
