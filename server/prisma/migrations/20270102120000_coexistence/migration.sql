-- AlterTable
ALTER TABLE "WhatsAppPhoneNumber" ADD COLUMN "onBusinessApp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "contactsRequestedAt" TIMESTAMP(3),
ADD COLUMN "historyRequestedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "origin" TEXT;
