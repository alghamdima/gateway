-- Reverses 0053 (catalog pins). Run by hand, then remove the 0053 row from
-- drizzle.__drizzle_migrations. Revert the API and the web app first.
DROP TABLE "catalog_pin";
