-- Reverses 0099 (the budget per member across the organization). Run by hand, with the gateway and the control
-- plane from before it, then remove the 0099 row from drizzle.__drizzle_migrations. The tables come back empty:
-- the budgets, their history, and the alert settings and deliveries 0099 deleted are not restored (staging held no
-- budget when they were dropped). Each plan gets the feature back as it had it, from the history row 0099 wrote.
CREATE TABLE "member_budget" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"organization_id" text NOT NULL REFERENCES "public"."organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "public"."user"("id") ON DELETE cascade,
	"window" text NOT NULL,
	"limit_micro_sar" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "member_budget_window_unique" UNIQUE("organization_id","user_id","window"),
	CONSTRAINT "member_budget_window" CHECK ("window" in ('daily', 'weekly', 'monthly', 'lifetime')),
	CONSTRAINT "member_budget_limit_range" CHECK ("limit_micro_sar" between 1 and 4000000000000)
);
CREATE TABLE "member_budget_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_budget_change_kind" CHECK ("kind" in ('budget_set', 'budget_removed'))
);
CREATE INDEX "member_budget_change_member_idx" ON "member_budget_change" USING btree ("organization_id","user_id","changed_at");
CREATE OR REPLACE FUNCTION "public"."reject_member_budget_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'member_budget_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "member_budget_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."member_budget_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_member_budget_change_change"();
GRANT SELECT ("organization_id", "user_id", "window", "limit_micro_sar") ON "public"."member_budget" TO "gateway_ledger";
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("feature" in ('dataPolicy', 'workspaces', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications', 'guardrails'));
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "plan_id", 'memberBudgets', ("before" -> 'features' ->> 'memberBudgets')::boolean
  FROM "plan_change" WHERE "after" ->> 'source' = 'migration 0099'
ON CONFLICT DO NOTHING;
ALTER TABLE "notification_destination" DROP CONSTRAINT "notification_destination_alerts";
ALTER TABLE "notification_destination" ADD CONSTRAINT "notification_destination_alerts" CHECK ("alerts" <@ array['workspace_budget', 'member_budget', 'model_deprecation', 'price_drop', 'new_model']::text[]);
ALTER TABLE "notification_recipient" DROP CONSTRAINT "notification_recipient_alert";
ALTER TABLE "notification_recipient" ADD CONSTRAINT "notification_recipient_alert" CHECK ("alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'member_budget', 'key_spend', 'new_model'));
ALTER TABLE "notification_setting" DROP CONSTRAINT "notification_setting_alert";
ALTER TABLE "notification_setting" ADD CONSTRAINT "notification_setting_alert" CHECK ("alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'member_budget', 'key_spend', 'new_model'));
