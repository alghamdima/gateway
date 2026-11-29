-- Owner, 2026-11-29: a model's input and output modalities follow what its providers say (the gateway's datasheet),
-- unless staff set them by hand. A model whose modalities staff already changed keeps them.
ALTER TABLE "catalog_model" ADD COLUMN "modalities_by_staff" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "catalog_model" m SET "modalities_by_staff" = true
 WHERE EXISTS (
   SELECT 1 FROM "catalog_model_change" c
    WHERE c."model_id" = m."id" AND c."changed_by" IS NOT NULL AND c."before" IS NOT NULL
      AND (c."before" -> 'inputModalities' IS DISTINCT FROM c."after" -> 'inputModalities'
        OR c."before" -> 'outputModalities' IS DISTINCT FROM c."after" -> 'outputModalities'));
