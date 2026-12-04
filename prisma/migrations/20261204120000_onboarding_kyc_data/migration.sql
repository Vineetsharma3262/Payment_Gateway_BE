-- India-KYC JSON blob written by the FE dashboard onboarding flow. Separate
-- from the US-KYB columns so the two surfaces can coexist during migration.
ALTER TABLE "onboarding_applications" ADD COLUMN IF NOT EXISTS "kyc_data" JSONB NOT NULL DEFAULT '{}';
