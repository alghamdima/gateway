-- SPEC C3 (PLANS-03, CAT-14, D8; owner, 2026-11-29): free models. Staff mark a model free (it is free only at
-- price 0), switch free models off, and set the daily limit per account (50, 1,000 once it has bought SAR 37.50)
-- and the most a free reply may hold; the credits plugin counts free requests per account and UTC day.
CREATE TABLE "free_request_day" (
	"organization_id" text NOT NULL,
	"day" date NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "free_request_day_organization_id_day_pk" PRIMARY KEY("organization_id","day"),
	CONSTRAINT "free_request_day_requests" CHECK ("free_request_day"."requests" >= 0)
);
--> statement-breakpoint
ALTER TABLE "credit_account" ADD COLUMN "bought_micro_sar" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_model" ADD COLUMN "is_free" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "is_free_models_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_daily_requests" integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_daily_requests_bought" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_bought_threshold_micro_sar" bigint DEFAULT 37500000 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "free_max_output_tokens" integer DEFAULT 4096 NOT NULL;--> statement-breakpoint
ALTER TABLE "free_request_day" ADD CONSTRAINT "free_request_day_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_free_models" CHECK ("catalog_settings"."free_daily_requests" between 0 and 1000000
        and "catalog_settings"."free_daily_requests_bought" between "catalog_settings"."free_daily_requests" and 1000000
        and "catalog_settings"."free_bought_threshold_micro_sar" between 0 and 4000000000000
        and "catalog_settings"."free_max_output_tokens" between 1 and 1000000);--> statement-breakpoint
-- what an account has bought: paid top-ups net of their refunds, kept with each entry; the account row is made
-- here when the entry comes first (applyEntry writes the entry, then the account)
CREATE OR REPLACE FUNCTION "public"."credit_account_bought"()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."kind" IN ('top_up', 'refund') THEN
    INSERT INTO "public"."credit_account" ("organization_id", "balance", "bought_micro_sar")
    VALUES (NEW."organization_id", 0, NEW."amount")
    ON CONFLICT ("organization_id") DO UPDATE
      SET "bought_micro_sar" = "credit_account"."bought_micro_sar" + EXCLUDED."bought_micro_sar";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "credit_account_bought_trigger"
AFTER INSERT ON "public"."credit_ledger_entry"
FOR EACH ROW
EXECUTE FUNCTION "public"."credit_account_bought"();--> statement-breakpoint
UPDATE "credit_account" a SET "bought_micro_sar" = coalesce(
  (SELECT sum("amount") FROM "credit_ledger_entry" e
    WHERE e."organization_id" = a."organization_id" AND e."kind" IN ('top_up', 'refund')), 0);--> statement-breakpoint
-- the credits plugin decides a free request in one statement: the switch and limits, the account's purchases,
-- its plan, and today's count, which it alone raises
GRANT SELECT ("is_free") ON "public"."catalog_model" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("id", "is_free_models_enabled", "free_daily_requests", "free_daily_requests_bought", "free_bought_threshold_micro_sar", "free_max_output_tokens") ON "public"."catalog_settings" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("organization_id", "plan_id") ON "public"."account_plan" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "public"."free_request_day" TO "gateway_ledger";
