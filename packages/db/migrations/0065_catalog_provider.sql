-- SPEC C10 (docs/platform/plans/providers.md): a provider's profile as the catalog shows it, its logo (bytes kept apart
-- so lists never read them) and the append-only history of staff's changes.
CREATE TABLE "catalog_provider" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"headquarters" text,
	"terms_url" text,
	"privacy_url" text,
	"accepts_byok" boolean DEFAULT false NOT NULL,
	"logo_hash" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "catalog_provider_id" CHECK (char_length("catalog_provider"."id") between 1 and 64 and "catalog_provider"."id" !~ '[/[:space:]]'),
	CONSTRAINT "catalog_provider_fields" CHECK (char_length("catalog_provider"."display_name") between 1 and 80
        and char_length("catalog_provider"."description") <= 1000
        and ("catalog_provider"."headquarters" is null or "catalog_provider"."headquarters" ~ '^[A-Z]{2}$')
        and ("catalog_provider"."terms_url" is null or ("catalog_provider"."terms_url" ~ '^https://' and char_length("catalog_provider"."terms_url") <= 500))
        and ("catalog_provider"."privacy_url" is null or ("catalog_provider"."privacy_url" ~ '^https://' and char_length("catalog_provider"."privacy_url") <= 500))
        and ("catalog_provider"."logo_hash" is null or "catalog_provider"."logo_hash" ~ '^[0-9a-f]{64}$'))
);
--> statement-breakpoint
CREATE TABLE "catalog_provider_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalog_provider_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"provider_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_provider_logo" (
	"provider_id" text PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_provider_logo_fields" CHECK ("catalog_provider_logo"."content_type" in ('image/png', 'image/webp', 'image/svg+xml')
        and octet_length("catalog_provider_logo"."bytes") between 1 and 204800
        and "catalog_provider_logo"."hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "catalog_provider_logo" ADD CONSTRAINT "catalog_provider_logo_provider_id_catalog_provider_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."catalog_provider"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_provider_change_provider_idx" ON "catalog_provider_change" USING btree ("provider_id","changed_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_catalog_provider_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'catalog_provider_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "catalog_provider_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."catalog_provider_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_catalog_provider_change_change"();
