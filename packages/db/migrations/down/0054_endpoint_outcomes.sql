-- Reverses 0054 (endpoint outcomes). Run by hand, then remove the 0054 row from drizzle.__drizzle_migrations.
ALTER TABLE "model_endpoint_stat_hourly" DROP COLUMN "tool_calls_checked";
ALTER TABLE "model_endpoint_stat_hourly" DROP COLUMN "tool_calls_invalid";
ALTER TABLE "model_endpoint_stat_hourly" DROP COLUMN "structured_checked";
ALTER TABLE "model_endpoint_stat_hourly" DROP COLUMN "structured_invalid";
