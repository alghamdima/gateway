ALTER TABLE "catalog_model_endpoint" ADD COLUMN "video_durations" integer[];--> statement-breakpoint
ALTER TABLE "catalog_model_endpoint" ADD COLUMN "video_sizes" text[];--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "video_hold_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_model_endpoint" ADD CONSTRAINT "catalog_model_endpoint_video_options" CHECK (("catalog_model_endpoint"."video_durations" is null or (cardinality("catalog_model_endpoint"."video_durations") between 1 and 20
          and 0 < all("catalog_model_endpoint"."video_durations") and 600 >= all("catalog_model_endpoint"."video_durations")))
        and ("catalog_model_endpoint"."video_sizes" is null or cardinality("catalog_model_endpoint"."video_sizes") between 1 and 20));--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_video_hold_hours_range" CHECK ("catalog_settings"."video_hold_hours" between 1 and 720);--> statement-breakpoint
GRANT SELECT ("video_durations", "video_sizes") ON "public"."catalog_model_endpoint" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("video_hold_hours") ON "public"."catalog_settings" TO "gateway_ledger";
