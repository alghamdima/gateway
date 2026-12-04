-- Model alerts (docs/platform/plans/notifications.md, stage 2; CAT-15): a model's retirement date and replacement,
-- and where each alert job stopped.
CREATE TABLE "notification_job_cursor" (
	"job" text PRIMARY KEY NOT NULL,
	"cursor" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_model" ADD COLUMN "retires_on" date;--> statement-breakpoint
ALTER TABLE "catalog_model" ADD COLUMN "replacement_model_id" text;--> statement-breakpoint
ALTER TABLE "catalog_model" ADD CONSTRAINT "catalog_model_replacement" CHECK ("catalog_model"."replacement_model_id" is null or ("catalog_model"."retires_on" is not null and "catalog_model"."replacement_model_id" <> "catalog_model"."id"));