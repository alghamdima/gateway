-- The catalog's record of each model and the gateway pairs that serve it (SPEC B1,
-- docs/platform/plans/catalog-foundation.md). Only published models are served: the credits
-- plugin reads catalog_model_endpoint joined to catalog_model and refuses the rest.
CREATE TABLE "catalog_model" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"input_modalities" text[] DEFAULT array['text']::text[] NOT NULL,
	"output_modalities" text[] DEFAULT array['text']::text[] NOT NULL,
	"released_on" date,
	"price_unit" text DEFAULT 'tokens' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "catalog_model_id" CHECK (char_length("catalog_model"."id") between 3 and 200 and "catalog_model"."id" ~ '^[^/[:space:]]+/[^[:space:]]+$'),
	CONSTRAINT "catalog_model_name" CHECK (char_length("catalog_model"."name") between 1 and 200),
	CONSTRAINT "catalog_model_description" CHECK (char_length("catalog_model"."description") <= 4000),
	CONSTRAINT "catalog_model_modalities" CHECK (cardinality("catalog_model"."input_modalities") between 1 and 5
        and "catalog_model"."input_modalities" <@ array['text', 'image', 'audio', 'video', 'file']::text[]
        and cardinality("catalog_model"."output_modalities") between 1 and 5
        and "catalog_model"."output_modalities" <@ array['text', 'image', 'audio', 'video', 'embeddings']::text[]),
	CONSTRAINT "catalog_model_price_unit" CHECK ("catalog_model"."price_unit" in ('tokens', 'characters', 'seconds', 'items')),
	CONSTRAINT "catalog_model_status" CHECK ("catalog_model"."status" in ('draft', 'published', 'hidden'))
);
--> statement-breakpoint
CREATE TABLE "catalog_model_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalog_model_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"model_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_model_endpoint" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalog_model_endpoint_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"model_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "catalog_model_endpoint_pair_unique" UNIQUE("provider","provider_model"),
	CONSTRAINT "catalog_model_endpoint_names" CHECK (char_length("catalog_model_endpoint"."provider") between 1 and 200
        and char_length("catalog_model_endpoint"."provider_model") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "catalog_model_endpoint" ADD CONSTRAINT "catalog_model_endpoint_model_id_catalog_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."catalog_model"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_model_status_idx" ON "catalog_model" USING btree ("status");--> statement-breakpoint
CREATE INDEX "catalog_model_change_model_idx" ON "catalog_model_change" USING btree ("model_id","changed_at");--> statement-breakpoint
CREATE INDEX "catalog_model_endpoint_model_idx" ON "catalog_model_endpoint" USING btree ("model_id");;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_catalog_model_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'catalog_model_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "catalog_model_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."catalog_model_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_catalog_model_change_change"();--> statement-breakpoint
-- The credits plugin refuses a model that is not published: it reads these columns only.
GRANT SELECT ("id", "status") ON "public"."catalog_model" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("model_id", "provider", "provider_model") ON "public"."catalog_model_endpoint" TO "gateway_ledger";--> statement-breakpoint
-- What is on offer today stays on offer: every model with a provider-wide price of ours in force
-- that has an input and an output rate, which is what /api/v1/models lists (modules/v1/models.ts).
-- Its id is the one customers send today; staff describe it later.
WITH in_force AS (
  SELECT DISTINCT ON ("provider", lower("model")) "provider", "model", "input_usd", "output_usd"
    FROM "model_price"
   WHERE "provider_key_id" IS NULL AND "effective_from" <= now()
   ORDER BY "provider", lower("model"), "effective_from" DESC
), offered AS (
  SELECT "provider", "model" FROM in_force
   WHERE "input_usd" IS NOT NULL AND "output_usd" IS NOT NULL
), models AS (
  INSERT INTO "catalog_model" ("id", "name", "status")
  SELECT "provider" || '/' || "model", "model", 'published' FROM offered
  RETURNING "id", "name", "status"
), endpoints AS (
  INSERT INTO "catalog_model_endpoint" ("model_id", "provider", "provider_model")
  SELECT "provider" || '/' || "model", "provider", "model" FROM offered
)
INSERT INTO "catalog_model_change" ("model_id", "before", "after")
SELECT "id", NULL, jsonb_build_object('name', "name", 'status', "status", 'source', 'migration 0049') FROM models;
