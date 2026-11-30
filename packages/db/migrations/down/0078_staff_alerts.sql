-- Reverses 0078. Run by hand, then remove the 0078 row from drizzle.__drizzle_migrations.
DROP TABLE "staff_alert_state";
ALTER TABLE "notification_defaults" DROP CONSTRAINT "notification_defaults_staff_alerts";
ALTER TABLE "notification_defaults" DROP COLUMN "provider_limit_alert_percent";
ALTER TABLE "notification_defaults" DROP COLUMN "reconciliation_tolerance_ratio_ppm";
ALTER TABLE "notification_defaults" DROP COLUMN "reconciliation_tolerance_micro_usd";
ALTER TABLE "notification_defaults" DROP COLUMN "staff_alert_emails";
