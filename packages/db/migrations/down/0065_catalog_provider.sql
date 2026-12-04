-- Reverses 0065 (provider profiles). Run by hand, then remove the 0065 row from drizzle.__drizzle_migrations.
DROP TRIGGER IF EXISTS "catalog_provider_change_append_only_trigger" ON "public"."catalog_provider_change";
DROP FUNCTION IF EXISTS "public"."reject_catalog_provider_change_change"();
DROP TABLE IF EXISTS "catalog_provider_logo";
DROP TABLE IF EXISTS "catalog_provider_change";
DROP TABLE IF EXISTS "catalog_provider";
