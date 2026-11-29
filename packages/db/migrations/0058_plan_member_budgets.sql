-- SPEC C2: member budgets are a plan feature, as workspace budgets are. Each plan starts with it on
-- exactly when it has workspace budgets; staff change it at /admin/plans.
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits'));--> statement-breakpoint
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "plan_id", 'memberBudgets', "is_enabled" FROM "plan_feature" WHERE "feature" = 'workspaceBudgets'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "plan_id", jsonb_build_object('features', jsonb_build_object('memberBudgets', "is_enabled"), 'source', 'migration 0058')
  FROM "plan_feature" WHERE "feature" = 'memberBudgets';
