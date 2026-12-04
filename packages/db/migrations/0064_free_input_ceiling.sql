-- SPEC C3: a staff-set ceiling on a free request's input (8,192 tokens to start), so that with the output cap and one
-- answer per request a free request's cost to the platform is bounded.
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_free_models";--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_max_input_tokens" integer DEFAULT 8192 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_free_models" CHECK ("catalog_settings"."free_daily_requests" between 0 and 1000000
        and "catalog_settings"."free_daily_requests_bought" between "catalog_settings"."free_daily_requests" and 1000000
        and "catalog_settings"."free_bought_threshold_micro_sar" between 0 and 4000000000000
        and "catalog_settings"."free_max_output_tokens" between 1 and 1000000
        and "catalog_settings"."free_max_input_tokens" between 1 and 1000000);--> statement-breakpoint
GRANT SELECT ("free_max_input_tokens") ON "public"."catalog_settings" TO "gateway_ledger";
