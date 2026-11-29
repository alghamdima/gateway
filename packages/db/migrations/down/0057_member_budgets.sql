-- Reverses 0057 (member budgets). Run by hand, then remove the 0057 row from drizzle.__drizzle_migrations.
DROP TRIGGER "member_budgets_leave_with_member_trigger" ON "public"."member";
DROP FUNCTION "public"."member_budgets_leave_with_member"();
DROP TABLE "member_budget_change";
DROP FUNCTION "public"."reject_member_budget_change_change"();
DROP TABLE "member_budget";
