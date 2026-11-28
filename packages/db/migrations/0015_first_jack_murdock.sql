CREATE OR REPLACE FUNCTION "public"."delete_customers_on_organization_delete"()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM "public"."customer" WHERE "reference_id" = OLD."id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "delete_customers_on_organization_delete_trigger"
AFTER DELETE ON "public"."organization"
FOR EACH ROW
EXECUTE FUNCTION "public"."delete_customers_on_organization_delete"();