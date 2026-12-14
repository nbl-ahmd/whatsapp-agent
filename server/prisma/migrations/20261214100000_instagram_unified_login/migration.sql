-- AlterTable
ALTER TABLE "InstagramAccount" ALTER COLUMN "tokenExpiresAt" DROP NOT NULL;


-- Tokens from the previous login do not work with this one.
UPDATE "InstagramAccount" SET "status" = 'reconnect_required';
