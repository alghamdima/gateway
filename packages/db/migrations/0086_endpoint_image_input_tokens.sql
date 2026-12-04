ALTER TABLE "catalog_model_endpoint" DROP CONSTRAINT "catalog_model_endpoint_image_output_tokens_by_quality";--> statement-breakpoint
ALTER TABLE "catalog_model_endpoint" ADD COLUMN "image_input_tokens_max" integer;--> statement-breakpoint
ALTER TABLE "catalog_model_endpoint" ADD CONSTRAINT "catalog_model_endpoint_image_output_tokens_by_quality" CHECK (("catalog_model_endpoint"."image_input_tokens_max" is null or "catalog_model_endpoint"."image_input_tokens_max" between 1 and 1000000)
        and ("catalog_model_endpoint"."image_output_tokens_low" is null or "catalog_model_endpoint"."image_output_tokens_low" between 1 and 1000000)
        and ("catalog_model_endpoint"."image_output_tokens_medium" is null or "catalog_model_endpoint"."image_output_tokens_medium" between 1 and 1000000));--> statement-breakpoint
GRANT SELECT ("image_input_tokens_max") ON "public"."catalog_model_endpoint" TO "gateway_ledger";