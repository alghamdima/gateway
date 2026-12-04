-- Reverses 0087. Run by hand, then remove the 0087 row from drizzle.__drizzle_migrations.
REVOKE UPDATE ("batch_request_id") ON "public"."credit_reservation" FROM "gateway_ledger";
REVOKE SELECT ("batch_hold_hours", "batch_max_requests") ON "public"."catalog_settings" FROM "gateway_ledger";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_batch_keep_days_range";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_batch_max_requests_range";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_batch_hold_hours_range";
DROP INDEX "credit_reservation_batchRequestId_idx";
ALTER TABLE "catalog_settings" DROP COLUMN "batch_keep_days";
ALTER TABLE "catalog_settings" DROP COLUMN "batch_max_requests";
ALTER TABLE "catalog_settings" DROP COLUMN "batch_hold_hours";
ALTER TABLE "credit_reservation" DROP COLUMN "batch_request_id";
