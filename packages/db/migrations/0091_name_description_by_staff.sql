-- Owner, 2026-12-02: a model's name and description follow what its provider says in its own list of models,
-- unless staff wrote them by hand. Every description written so far is staff's and stays; every name follows the provider.
ALTER TABLE "catalog_model" ADD COLUMN "name_by_staff" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_model" ADD COLUMN "description_by_staff" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "catalog_model" SET "description_by_staff" = true WHERE "description" <> '';
