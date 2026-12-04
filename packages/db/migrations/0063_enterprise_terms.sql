-- SPEC C3 (PLANS-08; owner, 2026-11-29): an Enterprise account's terms as agreed, recorded by staff; changes are in the audit log.
CREATE TABLE "enterprise_terms" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"payment_terms" text DEFAULT '' NOT NULL,
	"support_contact" text DEFAULT '' NOT NULL,
	"service_level" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "enterprise_terms_lengths" CHECK (char_length("enterprise_terms"."payment_terms") <= 500
        and char_length("enterprise_terms"."support_contact") <= 500
        and char_length("enterprise_terms"."service_level") <= 500
        and char_length("enterprise_terms"."notes") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "enterprise_terms" ADD CONSTRAINT "enterprise_terms_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;