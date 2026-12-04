-- Reverses 0049 (the catalog's model records, SPEC B1). Run by hand, then remove the 0049 row
-- from drizzle.__drizzle_migrations. Revert the gateway first: its credits plugin refuses every
-- model while it cannot read catalog_model_endpoint. Then revert the API and the web app.
DROP TRIGGER "catalog_model_change_append_only_trigger" ON "public"."catalog_model_change";
DROP FUNCTION "public"."reject_catalog_model_change_change"();
DROP TABLE "catalog_model_endpoint";
DROP TABLE "catalog_model_change";
DROP TABLE "catalog_model";
