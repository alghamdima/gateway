-- SPEC C3 (owner, 2026-11-29): customers change their own plan; a staff-set wait between their changes, 30 days to
-- start, so a lower fee cannot be had by switching just to top up.
ALTER TABLE "account_settings" ADD COLUMN "plan_change_wait_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "account_settings" ADD CONSTRAINT "account_settings_plan_change_wait_range" CHECK ("account_settings"."plan_change_wait_days" between 0 and 365);