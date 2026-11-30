-- Reverses 0073: no management keys. Keys made without a creator must be given one (or deleted) first, since the
-- column becomes required again; plan_change keeps its rows (append-only). Run by hand, then remove the 0073 row from drizzle.__drizzle_migrations.
DELETE FROM "plan_feature" WHERE "feature" = 'managementKeys';
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits'));
ALTER TABLE "api_key" DROP CONSTRAINT "api_key_origin";
ALTER TABLE "api_key" DROP COLUMN "created_by_management_key_id";
ALTER TABLE "api_key" ALTER COLUMN "created_by" SET NOT NULL;
DROP TABLE "management_key";
