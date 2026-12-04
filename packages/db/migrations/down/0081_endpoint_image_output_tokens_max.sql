-- Reverses 0081. Run by hand, then remove the 0081 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("image_output_tokens_max") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_image_output_tokens_max_range";
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "image_output_tokens_max";
