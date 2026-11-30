-- Rate limits per plan (ADR 0022; owner, 2026-11-30): requests a second, requests a minute and tokens a minute on
-- each plan, an organization's own limits replacing its plan's, and one usage row an organization that the credits
-- plugin counts in as each request is admitted. Until now an account had no limit unless staff gave it one.
CREATE TABLE "rate_limit_usage" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"second_start" timestamp with time zone NOT NULL,
	"second_requests" integer DEFAULT 0 NOT NULL,
	"minute_start" timestamp with time zone NOT NULL,
	"minute_requests" integer DEFAULT 0 NOT NULL,
	"minute_tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_usage_counts" CHECK ("rate_limit_usage"."second_requests" >= 0 and "rate_limit_usage"."minute_requests" >= 0 and "rate_limit_usage"."minute_tokens" >= 0)
);
--> statement-breakpoint
ALTER TABLE "organization_rate_limit" ADD COLUMN "requests_per_second" integer;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "requests_per_second" integer;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "requests_per_minute" integer;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "tokens_per_minute" bigint;--> statement-breakpoint
ALTER TABLE "rate_limit_usage" ADD CONSTRAINT "rate_limit_usage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_rate_limit" ADD CONSTRAINT "organization_rate_limit_second_positive" CHECK ("organization_rate_limit"."requests_per_second" is null or "organization_rate_limit"."requests_per_second" > 0);--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_rate_limits" CHECK (("plan"."requests_per_second" is null or "plan"."requests_per_second" between 1 and 10000)
        and ("plan"."requests_per_minute" is null or "plan"."requests_per_minute" between 1 and 600000)
        and ("plan"."tokens_per_minute" is null or "plan"."tokens_per_minute" between 1 and 10000000000));--> statement-breakpoint
-- Starting limits, for staff to change at /admin/plans: no plan is left without a limit.
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', v.id,
       jsonb_build_object('requestsPerSecond', NULL, 'requestsPerMinute', NULL, 'tokensPerMinute', NULL),
       jsonb_build_object('requestsPerSecond', v.rps, 'requestsPerMinute', v.rpm, 'tokensPerMinute', v.tpm, 'source', 'migration 0069')
  FROM (VALUES ('free', 2, 20, 100000::bigint), ('standard', 10, 300, 1000000::bigint),
               ('business', 30, 1000, 4000000::bigint), ('enterprise', 100, 3000, 10000000::bigint)) AS v(id, rps, rpm, tpm)
  JOIN "plan" p ON p."id" = v.id;--> statement-breakpoint
UPDATE "plan" SET "requests_per_second" = v.rps, "requests_per_minute" = v.rpm, "tokens_per_minute" = v.tpm
  FROM (VALUES ('free', 2, 20, 100000::bigint), ('standard', 10, 300, 1000000::bigint),
               ('business', 30, 1000, 4000000::bigint), ('enterprise', 100, 3000, 10000000::bigint)) AS v(id, rps, rpm, tpm)
 WHERE "plan"."id" = v.id;--> statement-breakpoint
-- the credits plugin reads the limits and keeps the counts
GRANT SELECT ("id", "is_default", "requests_per_second", "requests_per_minute", "tokens_per_minute") ON "public"."plan" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("organization_id", "requests_per_second", "requests_per_minute", "tokens_per_minute") ON "public"."organization_rate_limit" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "public"."rate_limit_usage" TO "gateway_ledger";
