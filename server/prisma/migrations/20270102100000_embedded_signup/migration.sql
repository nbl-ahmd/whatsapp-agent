-- AlterTable
ALTER TABLE "WhatsAppAccount" ADD COLUMN     "connectionMethod" TEXT NOT NULL DEFAULT 'manual',
ADD COLUMN     "tokenExpiresAt" TIMESTAMP(3);
