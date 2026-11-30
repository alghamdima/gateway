-- Reverses 0074 (after 0075's reverse has put low_balance_alert back). Run by hand, then remove the 0074 row from
-- drizzle.__drizzle_migrations. plan_change keeps its rows (append-only).
DELETE FROM "plan_feature" WHERE "feature" = 'advancedNotifications';
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys'));
DROP TABLE "notification_delivery";
DROP TABLE "low_balance_watch";
DROP TABLE "notification_recipient";
DROP TABLE "notification_setting";
DROP TABLE "notification_defaults_change";
DROP TABLE "notification_defaults";
