CREATE TABLE "batch" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"api_key_id" text,
	"virtual_key_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_batch_id" text NOT NULL,
	"model" text NOT NULL,
	"endpoint" text NOT NULL,
	"request_count" integer NOT NULL,
	"request_id" text NOT NULL,
	"status" text NOT NULL,
	"keep_until" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "batch_request_count_positive" CHECK ("batch"."request_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "batch" ADD CONSTRAINT "batch_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch" ADD CONSTRAINT "batch_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "batch_provider_batch_idx" ON "batch" USING btree ("provider","provider_batch_id");--> statement-breakpoint
CREATE INDEX "batch_virtualKey_created_idx" ON "batch" USING btree ("virtual_key_id","created_at");--> statement-breakpoint
CREATE INDEX "batch_keep_idx" ON "batch" USING btree ("keep_until") WHERE "batch"."deleted_at" is null;