-- Slack and webhook destinations for alerts (docs/platform/plans/notifications.md, stage 4), and how many failed
-- sends in a row switch one off (a staff default).
CREATE TABLE "notification_destination" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"url_encrypted" text NOT NULL,
	"hint" text NOT NULL,
	"secret_encrypted" text,
	"alerts" text[] NOT NULL,
	"disabled_at" timestamp with time zone,
	"disabled_reason" text,
	"consecutive_failures" smallint DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_destination_kind" CHECK ("notification_destination"."kind" in ('slack', 'webhook')),
	CONSTRAINT "notification_destination_name" CHECK (char_length("notification_destination"."name") between 1 and 100),
	CONSTRAINT "notification_destination_alerts" CHECK ("notification_destination"."alerts" <@ array['workspace_budget', 'member_budget', 'model_deprecation', 'price_drop', 'new_model']::text[]),
	CONSTRAINT "notification_destination_secret" CHECK (("notification_destination"."kind" = 'webhook') = ("notification_destination"."secret_encrypted" is not null))
);
--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD COLUMN "destination_max_failures" smallint DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_destination" ADD CONSTRAINT "notification_destination_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_destination_organization_idx" ON "notification_destination" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD CONSTRAINT "notification_defaults_destination_failures" CHECK ("notification_defaults"."destination_max_failures" between 1 and 100);