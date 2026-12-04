-- Reverses 0050 (workspaces, SPEC B2). Run by hand, then remove the 0050 row from
-- drizzle.__drizzle_migrations. Revert the gateway first (its credits plugin reads the workspace
-- columns), then the API and the web app. Keys made under a workspace's gateway team stay there;
-- the gateway serves them all the same.
DROP TRIGGER "workspace_default_for_new_organization_trigger" ON "public"."organization";
DROP FUNCTION "public"."workspace_default_for_new_organization"();
DROP TRIGGER "workspace_default_for_new_member_trigger" ON "public"."member";
DROP FUNCTION "public"."workspace_default_for_new_member"();
DROP TRIGGER "workspace_members_leave_with_member_trigger" ON "public"."member";
DROP FUNCTION "public"."workspace_members_leave_with_member"();
DROP TRIGGER "workspace_change_append_only_trigger" ON "public"."workspace_change";
DROP FUNCTION "public"."reject_workspace_change_change"();
DROP INDEX "credit_ledger_entry_usage_workspaceId_createdAt_idx";
DROP INDEX "credit_reservation_open_workspaceId_idx";
ALTER TABLE "credit_ledger_entry" DROP COLUMN "workspace_id";
ALTER TABLE "credit_reservation" DROP COLUMN "workspace_id";
ALTER TABLE "api_key" DROP COLUMN "gateway_team_id";
ALTER TABLE "api_key" DROP COLUMN "workspace_id";
DROP TABLE "workspace_change";
DROP TABLE "workspace_budget";
DROP TABLE "workspace_member";
DROP TABLE "workspace";
