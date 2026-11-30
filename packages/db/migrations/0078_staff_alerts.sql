-- Alerts for staff (docs/platform/plans/notifications.md, stage 5; ADMIN-14): who receives them, the reconciliation's
-- tolerances (were constants) and when a provider limit of ours is worth telling staff about.
CREATE TABLE "staff_alert_state" (
	"key" text PRIMARY KEY NOT NULL,
	"notified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD COLUMN "staff_alert_emails" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD COLUMN "reconciliation_tolerance_micro_usd" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD COLUMN "reconciliation_tolerance_ratio_ppm" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD COLUMN "provider_limit_alert_percent" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD CONSTRAINT "notification_defaults_staff_alerts" CHECK (cardinality("notification_defaults"."staff_alert_emails") <= 10
        and "notification_defaults"."reconciliation_tolerance_micro_usd" between 0 and 1000000
        and "notification_defaults"."reconciliation_tolerance_ratio_ppm" between 0 and 1000000
        and "notification_defaults"."provider_limit_alert_percent" between 1 and 100);