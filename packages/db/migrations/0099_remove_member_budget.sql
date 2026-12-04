-- docs/platform/plans/openrouter-alignment.md, row 6 (owner, 2026-12-04: remove it). The budget per member across
-- the whole organization goes: OpenRouter has none, and a member's budget is a budget policy of a workspace (0093).
-- A new database never made any of this (0057 and 0058 no longer do); this takes it out of an older one: the two
-- tables with their grants and their history, the plan feature, and the alert about it.
--
-- DEPLOY ORDER. The gateway that no longer reads member_budget goes FIRST, then the web app, then this migration
-- LAST (a web app from before reads the table too: /api/v1/key, the member's profile, the spend alerts job).
-- A gateway from before 2026-12-04 reads member_budget in the statement every hold starts with: run this before
-- that gateway is replaced and it refuses every paid request (503) until it is. Nothing in SQL can tell which
-- gateway is running, so this file cannot guard against it.
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', "plan_id",
       jsonb_build_object('features', jsonb_build_object('memberBudgets', "is_enabled")),
       jsonb_build_object('features', jsonb_build_object('memberBudgets', NULL), 'source', 'migration 0099')
  FROM "plan_feature" WHERE "feature" = 'memberBudgets';--> statement-breakpoint
DELETE FROM "plan_feature" WHERE "feature" = 'memberBudgets';--> statement-breakpoint
DELETE FROM "notification_setting" WHERE "alert" = 'member_budget';--> statement-breakpoint
DELETE FROM "notification_recipient" WHERE "alert" = 'member_budget';--> statement-breakpoint
DELETE FROM "notification_delivery" WHERE "alert" = 'member_budget';--> statement-breakpoint
UPDATE "notification_destination" SET "alerts" = array_remove("alerts", 'member_budget')
 WHERE 'member_budget' = ANY ("alerts");--> statement-breakpoint
DROP TABLE IF EXISTS "member_budget" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "member_budget_change" CASCADE;--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."reject_member_budget_change_change"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."member_budgets_leave_with_member"() CASCADE;--> statement-breakpoint
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "notification_destination" DROP CONSTRAINT "notification_destination_alerts";--> statement-breakpoint
ALTER TABLE "notification_recipient" DROP CONSTRAINT "notification_recipient_alert";--> statement-breakpoint
ALTER TABLE "notification_setting" DROP CONSTRAINT "notification_setting_alert";--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'keyLimits', 'managementKeys', 'advancedNotifications', 'guardrails'));--> statement-breakpoint
ALTER TABLE "notification_destination" ADD CONSTRAINT "notification_destination_alerts" CHECK ("notification_destination"."alerts" <@ array['workspace_budget', 'model_deprecation', 'price_drop', 'new_model']::text[]);--> statement-breakpoint
ALTER TABLE "notification_recipient" ADD CONSTRAINT "notification_recipient_alert" CHECK ("notification_recipient"."alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'key_spend', 'new_model'));--> statement-breakpoint
ALTER TABLE "notification_setting" ADD CONSTRAINT "notification_setting_alert" CHECK ("notification_setting"."alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'key_spend', 'new_model'));
