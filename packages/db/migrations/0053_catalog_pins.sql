-- Models a user pins in the catalog (SPEC CAT-06, docs/platform/plans/model-page.md stage 9).
CREATE TABLE "catalog_pin" (
	"user_id" text NOT NULL,
	"model_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_pin_user_id_model_id_pk" PRIMARY KEY("user_id","model_id"),
	CONSTRAINT "catalog_pin_model_id" CHECK (char_length("catalog_pin"."model_id") between 3 and 200)
);
--> statement-breakpoint
ALTER TABLE "catalog_pin" ADD CONSTRAINT "catalog_pin_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;