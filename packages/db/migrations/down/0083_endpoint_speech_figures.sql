-- Reverses 0083. Run by hand, then remove the 0083 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("speech_output_tokens_per_1k_chars", "speech_seconds_per_1k_chars") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_speech_per_1k_chars";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "speech_output_tokens_per_1k_chars";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "speech_seconds_per_1k_chars";
