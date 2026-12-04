-- Reverses 0096 (free requests a minute). Run by hand, after the gateway that reads the column is rolled back,
-- then remove the 0096 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("free_requests_per_minute") ON "public"."catalog_settings" FROM "gateway_ledger";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_free_requests_per_minute_range";
ALTER TABLE "catalog_settings" DROP COLUMN "free_requests_per_minute";
ALTER TABLE "free_request_day" DROP CONSTRAINT "free_request_day_minute_requests";
ALTER TABLE "free_request_day" DROP COLUMN "minute_requests";
ALTER TABLE "free_request_day" DROP COLUMN "minute_start";
