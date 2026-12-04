-- docs/platform/plans/openrouter-alignment.md, row 10 (owner, 2026-12-04: as OpenRouter). Free models: a number of
-- requests a minute for every account, beside the day's. Staff set it with the other free-model settings; it starts
-- at OpenRouter's 20. The minute is counted on the row that counts the day (the clock's own minute, as
-- rate_limit_usage counts it), so both limits are decided in the plugin's one statement.
ALTER TABLE "free_request_day" ADD COLUMN "minute_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "free_request_day" ADD COLUMN "minute_requests" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_requests_per_minute" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "free_request_day" ADD CONSTRAINT "free_request_day_minute_requests" CHECK ("free_request_day"."minute_requests" >= 0);--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_free_requests_per_minute_range" CHECK ("catalog_settings"."free_requests_per_minute" between 1 and 10000);--> statement-breakpoint
-- the credits plugin reads the limit in the statement that counts a free request, and refuses every free request
-- while it cannot: apply this migration before the gateway that reads it
GRANT SELECT ("free_requests_per_minute") ON "public"."catalog_settings" TO "gateway_ledger";
