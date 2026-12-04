-- Reverses 0084. Run by hand, then remove the 0084 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("transcription_min_bytes_per_second") ON "public"."catalog_settings" FROM "gateway_ledger";
ALTER TABLE "catalog_settings" DROP CONSTRAINT "catalog_settings_transcription_min_bytes_per_second_range";
ALTER TABLE "catalog_settings" DROP COLUMN "transcription_min_bytes_per_second";
