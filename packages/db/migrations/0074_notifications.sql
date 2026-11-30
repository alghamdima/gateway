-- Notifications (docs/platform/plans/notifications.md; ORG-09, CAT-15, BILL-09, ADMIN-14; owner, 2026-11-30: as
-- OpenRouter). The low-balance setting moves here from low_balance_alert, which 0075 drops.
CREATE TABLE "low_balance_watch" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"notified_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_defaults" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"low_balance_threshold_micro_sar" bigint DEFAULT 20000000 NOT NULL,
	"low_balance_rearm_margin_micro_sar" bigint DEFAULT 5000000 NOT NULL,
	"recent_use_days" integer DEFAULT 30 NOT NULL,
	"shares_percent" smallint[] DEFAULT '{80,100}'::smallint[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "notification_defaults_single_row" CHECK ("notification_defaults"."id" = 1),
	CONSTRAINT "notification_defaults_low_balance" CHECK ("notification_defaults"."low_balance_threshold_micro_sar" between 1 and 1000000000000
        and "notification_defaults"."low_balance_rearm_margin_micro_sar" between 0 and 1000000000000),
	CONSTRAINT "notification_defaults_recent_use" CHECK ("notification_defaults"."recent_use_days" between 1 and 365),
	CONSTRAINT "notification_defaults_shares" CHECK (cardinality("notification_defaults"."shares_percent") between 1 and 5
        and 1 <= all("notification_defaults"."shares_percent") and 100 >= all("notification_defaults"."shares_percent"))
);
--> statement-breakpoint
CREATE TABLE "notification_defaults_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_defaults_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_delivery" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_delivery_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"alert" text NOT NULL,
	"event_key" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_delivery_once" UNIQUE("organization_id","alert","event_key","user_id")
);
--> statement-breakpoint
CREATE TABLE "notification_recipient" (
	"organization_id" text NOT NULL,
	"alert" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_recipient_organization_id_alert_user_id_pk" PRIMARY KEY("organization_id","alert","user_id"),
	CONSTRAINT "notification_recipient_alert" CHECK ("notification_recipient"."alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'member_budget', 'key_spend', 'new_model'))
);
--> statement-breakpoint
CREATE TABLE "notification_setting" (
	"organization_id" text NOT NULL,
	"alert" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"to_admins" boolean DEFAULT true NOT NULL,
	"threshold_micro_sar" bigint,
	"shares_percent" smallint[],
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "notification_setting_organization_id_alert_pk" PRIMARY KEY("organization_id","alert"),
	CONSTRAINT "notification_setting_alert" CHECK ("notification_setting"."alert" in ('low_balance', 'model_deprecation', 'price_drop', 'workspace_budget', 'member_budget', 'key_spend', 'new_model')),
	CONSTRAINT "notification_setting_threshold" CHECK ("notification_setting"."threshold_micro_sar" is null or "notification_setting"."threshold_micro_sar" between 1 and 1000000000000),
	CONSTRAINT "notification_setting_shares" CHECK ("notification_setting"."shares_percent" is null or (cardinality("notification_setting"."shares_percent") between 1 and 5
        and 1 <= all("notification_setting"."shares_percent") and 100 >= all("notification_setting"."shares_percent")))
);
--> statement-breakpoint
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "low_balance_watch" ADD CONSTRAINT "low_balance_watch_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_recipient" ADD CONSTRAINT "notification_recipient_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_recipient" ADD CONSTRAINT "notification_recipient_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_setting" ADD CONSTRAINT "notification_setting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_delivery_organization_idx" ON "notification_delivery" USING btree ("organization_id","created_at");--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications'));--> statement-breakpoint
-- the staff's defaults: one row, starting from what was the constant (SAR 20)
INSERT INTO "notification_defaults" ("id") VALUES (1) ON CONFLICT DO NOTHING;--> statement-breakpoint
-- each account's low-balance choice and a dip already alerted, from low_balance_alert where a database still has
-- it (a new one never makes it: 0025)
DO $$
BEGIN
  IF to_regclass('public.low_balance_alert') IS NOT NULL THEN
    INSERT INTO "notification_setting" ("organization_id", "alert", "is_enabled", "threshold_micro_sar", "updated_at")
    SELECT "organization_id", 'low_balance', "threshold_micro_sar" IS NOT NULL, "threshold_micro_sar", "updated_at"
      FROM "low_balance_alert";
    INSERT INTO "low_balance_watch" ("organization_id", "notified_at")
    SELECT "organization_id", "notified_at" FROM "low_balance_alert" WHERE "notified_at" IS NOT NULL;
  END IF;
END $$;--> statement-breakpoint
-- advanced notifications: Business and Enterprise as seeded (the pricing table); staff change it at /admin/plans
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "id", 'advancedNotifications', "id" IN ('business', 'enterprise') FROM "plan"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "plan_id", jsonb_build_object('features', jsonb_build_object('advancedNotifications', "is_enabled"), 'source', 'migration 0074')
  FROM "plan_feature" WHERE "feature" = 'advancedNotifications';
