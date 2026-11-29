-- Model page stage 8: per endpoint and hour, the answered calls that made a tool call or asked for
-- JSON, and how many were malformed. Older hours have 0 checked, which the page shows as no data.
ALTER TABLE "model_endpoint_stat_hourly" ADD COLUMN "tool_calls_checked" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "model_endpoint_stat_hourly" ADD COLUMN "tool_calls_invalid" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "model_endpoint_stat_hourly" ADD COLUMN "structured_checked" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "model_endpoint_stat_hourly" ADD COLUMN "structured_invalid" bigint DEFAULT 0 NOT NULL;