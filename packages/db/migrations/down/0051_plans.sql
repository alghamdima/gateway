-- Reverses 0051 (plans, SPEC B3). Run by hand, then remove the 0051 row from
-- drizzle.__drizzle_migrations. Revert the API and the web app first: they read the plan tables.
DROP TRIGGER "account_plan_for_new_organization_trigger" ON "public"."organization";
DROP FUNCTION "public"."account_plan_for_new_organization"();
DROP TRIGGER "plan_change_append_only_trigger" ON "public"."plan_change";
DROP FUNCTION "public"."reject_plan_change_change"();
DROP TABLE "plan_change";
DROP TABLE "account_plan";
DROP TABLE "plan_feature";
DROP TABLE "plan";
