ALTER TABLE "customer" RENAME COLUMN "user_id" TO "reference_id";--> statement-breakpoint
ALTER TABLE "customer" RENAME COLUMN "customer_id" TO "external_id";--> statement-breakpoint
ALTER TABLE "customer" DROP CONSTRAINT "customer_userId_unique";--> statement-breakpoint
ALTER TABLE "customer" DROP CONSTRAINT "customer_customerId_unique";--> statement-breakpoint
ALTER TABLE "customer" DROP CONSTRAINT "customer_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "provider" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_slug_uidx" ON "organization" USING btree ("slug");--> statement-breakpoint
ALTER TABLE "customer" DROP COLUMN "status";--> statement-breakpoint
DROP TYPE "public"."status";--> statement-breakpoint
ALTER TABLE "customer" DROP COLUMN "plan";--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_referenceId_provider_unique" UNIQUE("reference_id","provider");--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_externalId_provider_unique" UNIQUE("external_id","provider");--> statement-breakpoint
DROP TYPE "public"."plan";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."delete_customers_on_user_delete"()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM "public"."customer" WHERE "reference_id" = OLD."id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "delete_customers_on_user_delete_trigger"
AFTER DELETE ON "public"."user"
FOR EACH ROW
EXECUTE FUNCTION "public"."delete_customers_on_user_delete"();