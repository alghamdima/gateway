-- Reverses 0082. Run by hand, then remove the 0082 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("image_output_tokens_low", "image_output_tokens_medium") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_image_output_tokens_by_quality";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "image_output_tokens_low";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "image_output_tokens_medium";
