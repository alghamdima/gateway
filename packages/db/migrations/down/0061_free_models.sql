-- Reverses 0061 (free models). Run by hand, then remove the 0061 row from drizzle.__drizzle_migrations.
REVOKE SELECT, INSERT, UPDATE ON "public"."free_request_day" FROM "gateway_ledger";
REVOKE SELECT ("organization_id", "plan_id") ON "public"."account_plan" FROM "gateway_ledger";
REVOKE SELECT ("id", "is_free_models_enabled", "free_daily_requests", "free_daily_requests_bought", "free_bought_threshold_micro_sar", "free_max_output_tokens") ON "public"."catalog_settings" FROM "gateway_ledger";
REVOKE SELECT ("is_free") ON "public"."catalog_model" FROM "gateway_ledger";
DROP TRIGGER "credit_account_bought_trigger" ON "public"."credit_ledger_entry";
DROP FUNCTION "public"."credit_account_bought"();
DROP TABLE "free_request_day";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_free_models";
ALTER TABLE "catalog_settings" DROP COLUMN "free_max_output_tokens";
ALTER TABLE "catalog_settings" DROP COLUMN "free_bought_threshold_micro_sar";
ALTER TABLE "catalog_settings" DROP COLUMN "free_daily_requests_bought";
ALTER TABLE "catalog_settings" DROP COLUMN "free_daily_requests";
ALTER TABLE "catalog_settings" DROP COLUMN "is_free_models_enabled";
ALTER TABLE "catalog_model" DROP COLUMN "is_free";
ALTER TABLE "credit_account" DROP COLUMN "bought_micro_sar";
