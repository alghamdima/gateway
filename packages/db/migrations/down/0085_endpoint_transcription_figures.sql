-- Reverses 0085. Run by hand, then remove the 0085 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("transcription_audio_tokens_per_minute", "transcription_output_tokens_per_minute") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_transcription_tokens_per_minute";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "transcription_audio_tokens_per_minute";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "transcription_output_tokens_per_minute";
