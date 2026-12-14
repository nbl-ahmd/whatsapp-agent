-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "instagramId" TEXT,
ALTER COLUMN "waId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "channel" TEXT NOT NULL DEFAULT 'whatsapp',
ADD COLUMN     "instagramAccountId" TEXT,
ALTER COLUMN "phoneNumberId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "channel" TEXT NOT NULL DEFAULT 'whatsapp',
ADD COLUMN     "instagramAccountId" TEXT,
ALTER COLUMN "phoneNumberId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "InstagramAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "igUserId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "tokenExpiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'connected',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstagramAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InstagramAccount_igUserId_key" ON "InstagramAccount"("igUserId");

-- CreateIndex
CREATE INDEX "InstagramAccount_organizationId_idx" ON "InstagramAccount"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_organizationId_instagramId_key" ON "Contact"("organizationId", "instagramId");

-- CreateIndex
CREATE INDEX "Conversation_instagramAccountId_idx" ON "Conversation"("instagramAccountId");

-- CreateIndex
CREATE INDEX "Message_instagramAccountId_idx" ON "Message"("instagramAccountId");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstagramAccount" ADD CONSTRAINT "InstagramAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every conversation and message belongs to exactly one channel account.
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_one_account"
  CHECK (("phoneNumberId" IS NULL) <> ("instagramAccountId" IS NULL));
ALTER TABLE "Message" ADD CONSTRAINT "Message_one_account"
  CHECK (("phoneNumberId" IS NULL) <> ("instagramAccountId" IS NULL));
