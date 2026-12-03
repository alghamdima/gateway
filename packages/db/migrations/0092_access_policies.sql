CREATE TABLE "access_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"allowed_models" text[],
	"allowed_providers" text[],
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_policy_workspace_name_unique" UNIQUE("workspace_id","name"),
	CONSTRAINT "access_policy_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "access_policy_name" CHECK (char_length("access_policy"."name") between 1 and 200),
	CONSTRAINT "access_policy_models" CHECK ("access_policy"."allowed_models" is null or cardinality("access_policy"."allowed_models") between 1 and 2000),
	CONSTRAINT "access_policy_providers" CHECK ("access_policy"."allowed_providers" is null or cardinality("access_policy"."allowed_providers") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "access_policy_assignment" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "access_policy_assignment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"member_user_id" text,
	"key_id" text,
	"assigned_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_policy_assignment_subject_unique" UNIQUE NULLS NOT DISTINCT("workspace_id","member_user_id","key_id"),
	CONSTRAINT "access_policy_assignment_one_subject" CHECK (num_nonnulls("access_policy_assignment"."member_user_id", "access_policy_assignment"."key_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "access_policy_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "access_policy_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_policy_change_kind" CHECK ("access_policy_change"."kind" in ('created', 'updated', 'deleted', 'assigned', 'unassigned'))
);
--> statement-breakpoint
CREATE TABLE "access_policy_sync" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"applied_version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "access_policy_sync_versions" CHECK ("access_policy_sync"."version" >= 1 and "access_policy_sync"."applied_version" >= 0 and "access_policy_sync"."applied_version" <= "access_policy_sync"."version")
);
--> statement-breakpoint
ALTER TABLE "access_policy" ADD CONSTRAINT "access_policy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_key_id_api_key_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_policy_fk" FOREIGN KEY ("policy_id","workspace_id") REFERENCES "public"."access_policy"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_member_fk" FOREIGN KEY ("workspace_id","member_user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_sync" ADD CONSTRAINT "access_policy_sync_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_policy_assignment_policy_idx" ON "access_policy_assignment" USING btree ("policy_id");--> statement-breakpoint
CREATE INDEX "access_policy_assignment_key_idx" ON "access_policy_assignment" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "access_policy_change_workspace_idx" ON "access_policy_change" USING btree ("workspace_id","changed_at");--> statement-breakpoint
CREATE INDEX "access_policy_change_organization_idx" ON "access_policy_change" USING btree ("organization_id","changed_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_access_policy_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'access_policy_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "access_policy_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."access_policy_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_access_policy_change_change"();
