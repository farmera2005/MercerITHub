-- AlterEnum
ALTER TYPE "GroupSource" ADD VALUE 'AD';

-- AlterTable
ALTER TABLE "groups" ADD COLUMN     "ad_object_guid" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "ad_object_guid" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "groups_ad_object_guid_key" ON "groups"("ad_object_guid");

-- CreateIndex
CREATE UNIQUE INDEX "users_ad_object_guid_key" ON "users"("ad_object_guid");

