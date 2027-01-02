-- AlterTable
ALTER TABLE "Contact" ADD COLUMN "whatsappUserId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Contact_organizationId_whatsappUserId_key" ON "Contact"("organizationId", "whatsappUserId");
