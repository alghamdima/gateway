-- Model page stage 8: apps, keyed by the origin of their HTTP-Referer, shown publicly only once staff
-- approve them under a name they set; and each app's answered calls per model and hour.
CREATE TABLE "catalog_app" (
	"origin" text PRIMARY KEY NOT NULL,
	"suggested_title" text DEFAULT '' NOT NULL,
	"display_name" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "catalog_app_origin" CHECK (char_length("catalog_app"."origin") <= 255 and "catalog_app"."origin" ~ '^https?://[^/[:space:]@]+$'),
	CONSTRAINT "catalog_app_suggested_title" CHECK (char_length("catalog_app"."suggested_title") <= 128),
	CONSTRAINT "catalog_app_display_name" CHECK ("catalog_app"."display_name" is null or char_length("catalog_app"."display_name") between 1 and 80),
	CONSTRAINT "catalog_app_status" CHECK ("catalog_app"."status" in ('pending', 'approved', 'hidden') and ("catalog_app"."status" <> 'approved' or "catalog_app"."display_name" is not null))
);
--> statement-breakpoint
CREATE TABLE "model_app_stat_hourly" (
	"hour" timestamp with time zone NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"origin" text NOT NULL,
	"requests" bigint DEFAULT 0 NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "model_app_stat_hourly_hour_provider_model_origin_pk" PRIMARY KEY("hour","provider","model","origin"),
	CONSTRAINT "model_app_stat_hourly_on_the_hour" CHECK (date_trunc('hour', "model_app_stat_hourly"."hour") = "model_app_stat_hourly"."hour"),
	CONSTRAINT "model_app_stat_hourly_counts" CHECK ("model_app_stat_hourly"."requests" >= 0 and "model_app_stat_hourly"."tokens" >= 0)
);
--> statement-breakpoint
CREATE INDEX "catalog_app_status_idx" ON "catalog_app" USING btree ("status");--> statement-breakpoint
CREATE INDEX "model_app_stat_hourly_model_hour_idx" ON "model_app_stat_hourly" USING btree ("provider","model","hour");