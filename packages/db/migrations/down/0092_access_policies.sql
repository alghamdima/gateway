-- Reverses 0092 (model and provider access policies, and the guardrails plan feature). By hand, in this order:
--
-- 1. While this version of the app still runs, take every policy off and have every key pushed again,
--    so no key keeps a list an access policy narrowed:
--      DELETE FROM "access_policy_assignment";
--      UPDATE "access_policy_sync" SET "version" = "version" + 1;
--    then run the job POST /api/internal/data-policy (the lemru-job@data-policy timer does, every five
--    minutes) until its answer has "accessPolicies": { "failed": [] } and no workspace is left with
--    applied_version < version in access_policy_sync.
-- 2. Deploy the version before this one, run the statements below, then remove the 0092 row from
--    drizzle.__drizzle_migrations. plan_change keeps its rows (append-only).
DROP TRIGGER "access_policy_unassigned_with_key_trigger" ON "api_key";
DROP TRIGGER "access_policy_unassigned_with_member_trigger" ON "workspace_member";
DROP FUNCTION "public"."access_policy_unassigned_with_key"();
DROP FUNCTION "public"."access_policy_unassigned_with_member"();
DROP TABLE "access_policy_assignment";
DROP TABLE "access_policy_sync";
DROP TABLE "access_policy_change";
DROP FUNCTION "public"."reject_access_policy_change_change"();
DROP TABLE "access_policy";
DELETE FROM "plan_feature" WHERE "feature" = 'guardrails';
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications'));
ALTER TABLE "organization_data_policy" DROP COLUMN "sync_generation";
