-- docs/platform/plans/openrouter-alignment.md, row 15 (owner, 2026-12-04: as OpenRouter). Budgets on a workspace are
-- on every plan, so they are no plan feature any more: the feature's rows go, with what each plan had kept in the
-- history, and the list of features no longer takes the name. Budgets already set are untouched. A new database
-- gets the rows from migration 0051 and loses them here, so it ends as an existing one does.
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', "plan_id",
       jsonb_build_object('features', jsonb_build_object('workspaceBudgets', "is_enabled")),
       jsonb_build_object('features', jsonb_build_object('workspaceBudgets', NULL), 'source', 'migration 0097')
  FROM "plan_feature" WHERE "feature" = 'workspaceBudgets';--> statement-breakpoint
DELETE FROM "plan_feature" WHERE "feature" = 'workspaceBudgets';--> statement-breakpoint
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications', 'guardrails'));
