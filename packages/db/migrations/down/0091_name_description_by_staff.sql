-- Reverses 0091 (name and description written by staff). Run by hand, then remove the 0091 row from drizzle.__drizzle_migrations.
ALTER TABLE "catalog_model" DROP COLUMN "description_by_staff";
ALTER TABLE "catalog_model" DROP COLUMN "name_by_staff";
