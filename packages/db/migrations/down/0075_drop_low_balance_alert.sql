-- Reverses 0075: low_balance_alert again, filled from the settings of 0074. Run by hand, then remove the 0075 row
-- from drizzle.__drizzle_migrations.
CREATE TABLE "low_balance_alert" (
	"organization_id" text PRIMARY KEY NOT NULL REFERENCES "public"."organization"("id") ON DELETE cascade,
	"threshold_micro_sar" bigint,
	"notified_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "low_balance_alert_threshold_positive" CHECK ("threshold_micro_sar" is null or "threshold_micro_sar" > 0)
);
INSERT INTO "low_balance_alert" ("organization_id", "threshold_micro_sar", "notified_at")
SELECT s."organization_id",
       CASE WHEN s."is_enabled" THEN coalesce(s."threshold_micro_sar", d."low_balance_threshold_micro_sar") END,
       w."notified_at"
  FROM "notification_setting" s
  CROSS JOIN "notification_defaults" d
  LEFT JOIN "low_balance_watch" w ON w."organization_id" = s."organization_id"
 WHERE s."alert" = 'low_balance';
