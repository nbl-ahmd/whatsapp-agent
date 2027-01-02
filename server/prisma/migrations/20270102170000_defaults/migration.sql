-- New rows only. Nothing that is saved changes.
ALTER TABLE "AIAgent" ALTER COLUMN "model" SET DEFAULT '';
ALTER TABLE "Organization" ALTER COLUMN "plan" SET DEFAULT 'trial';
