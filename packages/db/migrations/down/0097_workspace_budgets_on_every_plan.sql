-- Reverses 0097 (workspace budgets on every plan). Run by hand, with the control plane that checks the feature,
-- then remove the 0097 row from drizzle.__drizzle_migrations. Each plan gets back what it had, read from the
-- history row 0097 wrote; plan_change is append-only, so that row stays.
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications', 'guardrails'));
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "plan_id", 'workspaceBudgets', ("before" -> 'features' ->> 'workspaceBudgets')::boolean
  FROM "plan_change" WHERE "after" ->> 'source' = 'migration 0097'
ON CONFLICT DO NOTHING;
