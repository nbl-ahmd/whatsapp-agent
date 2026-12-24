-- Who supplies the Meta and AI keys. "byok": the business's own. "managed": the platform's.
ALTER TABLE "Organization" ADD COLUMN "accountType" TEXT NOT NULL DEFAULT 'byok';
ALTER TABLE "Organization" ADD COLUMN "managedRequestedAt" TIMESTAMP(3);
-- The operator's own organization already runs on the platform's keys.
UPDATE "Organization" SET "accountType" = 'managed' WHERE "plan" = 'unlimited';

-- A business's own Meta app for Instagram.
ALTER TABLE "OrganizationSettings" ADD COLUMN "instagramAppId" TEXT;
ALTER TABLE "OrganizationSettings" ADD COLUMN "instagramAppSecret" TEXT;
ALTER TABLE "OrganizationSettings" ADD COLUMN "instagramConfigId" TEXT;
ALTER TABLE "OrganizationSettings" ADD COLUMN "instagramVerifyToken" TEXT;

-- Null means the rule runs on every channel, which is how rules worked before.
ALTER TABLE "Automation" ADD COLUMN "channel" TEXT;
UPDATE "Automation" SET "channel" = 'instagram' WHERE "trigger" = 'COMMENT_RECEIVED';
