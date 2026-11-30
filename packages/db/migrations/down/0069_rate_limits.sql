-- Reverses 0069 (rate limits per plan): accounts are again unlimited unless staff set an organization's own limit,
-- which nothing enforces any more. Run by hand, then remove the 0069 row from drizzle.__drizzle_migrations.
DROP TABLE "rate_limit_usage";
ALTER TABLE "organization_rate_limit" DROP CONSTRAINT "organization_rate_limit_second_positive";
ALTER TABLE "organization_rate_limit" DROP COLUMN "requests_per_second";
ALTER TABLE "plan" DROP CONSTRAINT "plan_rate_limits";
ALTER TABLE "plan" DROP COLUMN "requests_per_second";
ALTER TABLE "plan" DROP COLUMN "requests_per_minute";
ALTER TABLE "plan" DROP COLUMN "tokens_per_minute";
