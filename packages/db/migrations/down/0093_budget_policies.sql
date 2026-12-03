-- Reverses 0093 (budget policies). Deploy the gateway of the version before this one first: its credits
-- plugin does not read these tables, while this version's refuses every request once they are gone. Every
-- budget policy stops applying at once; the key limits and the workspace and member budgets are untouched.
-- Then run the statements below and remove the 0093 row from drizzle.__drizzle_migrations.
DROP FUNCTION "public"."budget_policies_of_key"(text);
DROP TRIGGER "budget_policy_unassigned_with_key_trigger" ON "api_key";
DROP TRIGGER "budget_policy_unassigned_with_member_trigger" ON "workspace_member";
DROP FUNCTION "public"."budget_policy_unassigned_with_key"();
DROP FUNCTION "public"."budget_policy_unassigned_with_member"();
DROP TABLE "budget_policy_assignment";
DROP TABLE "budget_policy_change";
DROP FUNCTION "public"."reject_budget_policy_change_change"();
DROP TABLE "budget_policy";
REVOKE SELECT ("workspace_id", "user_id") ON "public"."workspace_member" FROM "gateway_ledger";
REVOKE SELECT ("id") ON "public"."api_key" FROM "gateway_ledger";
