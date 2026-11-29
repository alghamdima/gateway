-- Reverses 0066 (modalities set by staff). Run by hand, then remove the 0066 row from drizzle.__drizzle_migrations.
ALTER TABLE "catalog_model" DROP COLUMN "modalities_by_staff";
