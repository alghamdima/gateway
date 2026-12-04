-- Reverses 0076. Run by hand, then remove the 0076 row from drizzle.__drizzle_migrations.
ALTER TABLE "catalog_model" DROP CONSTRAINT "catalog_model_replacement";
ALTER TABLE "catalog_model" DROP COLUMN "replacement_model_id";
ALTER TABLE "catalog_model" DROP COLUMN "retires_on";
DROP TABLE "notification_job_cursor";
