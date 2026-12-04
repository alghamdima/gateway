-- Reverses 0086. Run by hand, then remove the 0086 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("image_input_tokens_max") ON "public"."catalog_model_endpoint" FROM "gateway_ledger";
ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_image_output_tokens_by_quality";
ALTER TABLE "catalog_model_endpoint" ADD CONSTRAINT "catalog_model_endpoint_image_output_tokens_by_quality" CHECK (("image_output_tokens_low" is null or "image_output_tokens_low" between 1 and 1000000) and ("image_output_tokens_medium" is null or "image_output_tokens_medium" between 1 and 1000000));
ALTER TABLE "catalog_model_endpoint" DROP COLUMN "image_input_tokens_max";
