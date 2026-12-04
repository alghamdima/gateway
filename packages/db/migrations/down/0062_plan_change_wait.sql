-- Reverses 0062 (the wait between plan changes). Run by hand, then remove the 0062 row from drizzle.__drizzle_migrations.
ALTER TABLE "account_settings" DROP CONSTRAINT "account_settings_plan_change_wait_range";
ALTER TABLE "account_settings" DROP COLUMN "plan_change_wait_days";
