-- Reverses 0089. Run by hand, then remove the 0089 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("video_hold_hours") ON "public"."catalog_settings" FROM "gateway_ledger";
REVOKE SELECT ("video_durations", "video_sizes") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_video_hold_hours_range";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_video_options";
ALTER TABLE "catalog_settings" DROP COLUMN "video_hold_hours";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "video_sizes";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "video_durations";
