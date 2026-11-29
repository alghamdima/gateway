-- Reverses 0058 (the member budgets plan feature). Run by hand, then remove the 0058 row from drizzle.__drizzle_migrations.
-- plan_change is append-only: its 0058 rows stay as history.
DELETE FROM "plan_feature" WHERE "feature" = 'memberBudgets';
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'keyLimits'));
