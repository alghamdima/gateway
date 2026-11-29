-- Reverses 0064 (the free input ceiling). Run by hand, then remove the 0064 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("free_max_input_tokens") ON "public"."catalog_settings" FROM "gateway_ledger";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_free_models";
ALTER TABLE "catalog_settings" DROP COLUMN "free_max_input_tokens";
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_free_models" CHECK ("free_daily_requests" between 0 and 1000000 and "free_daily_requests_bought" between "free_daily_requests" and 1000000 and "free_bought_threshold_micro_sar" between 0 and 4000000000000 and "free_max_output_tokens" between 1 and 1000000);
