-- Reverses 0077. Run by hand, then remove the 0077 row from drizzle.__drizzle_migrations.
ALTER TABLE "notification_defaults" DROP CONSTRAINT "notification_defaults_destination_failures";
ALTER TABLE "notification_defaults" DROP COLUMN "destination_max_failures";
DROP TABLE "notification_destination";
