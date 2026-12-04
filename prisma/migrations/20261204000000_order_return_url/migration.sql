-- Adds a merchant-provided redirect target for hosted checkout success.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "return_url" VARCHAR(500);
