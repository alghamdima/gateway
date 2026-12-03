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
	"changed_by" text,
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
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "organization_data_policy" ADD COLUMN "sync_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "access_policy" ADD CONSTRAINT "access_policy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_key_id_api_key_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_policy_fk" FOREIGN KEY ("policy_id","workspace_id") REFERENCES "public"."access_policy"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_assignment" ADD CONSTRAINT "access_policy_assignment_member_fk" FOREIGN KEY ("workspace_id","member_user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_policy_sync" ADD CONSTRAINT "access_policy_sync_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_policy_assignment_policy_idx" ON "access_policy_assignment" USING btree ("policy_id");--> statement-breakpoint
CREATE INDEX "access_policy_assignment_key_idx" ON "access_policy_assignment" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "access_policy_change_workspace_idx" ON "access_policy_change" USING btree ("workspace_id","changed_at");--> statement-breakpoint
CREATE INDEX "access_policy_change_organization_idx" ON "access_policy_change" USING btree ("organization_id","changed_at");--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys', 'advancedNotifications', 'guardrails'));--> statement-breakpoint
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
EXECUTE FUNCTION "public"."reject_access_policy_change_change"();--> statement-breakpoint
-- An assignment that goes with its subject is in the history too, by whatever path the subject went:
-- a member who left the organization (or was taken out of the workspace), a key that was deleted.
-- changed_by is null: the database did it. Nothing is written when the workspace itself is going.
CREATE OR REPLACE FUNCTION "public"."access_policy_unassigned_with_member"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."access_policy_change" ("organization_id", "workspace_id", "policy_id", "kind", "before")
  SELECT w."organization_id", a."workspace_id", a."policy_id", 'unassigned',
         jsonb_build_object('memberUserId', a."member_user_id", 'keyId', NULL)
    FROM "public"."access_policy_assignment" a
    JOIN "public"."workspace" w ON w."id" = a."workspace_id"
   WHERE a."workspace_id" = OLD."workspace_id" AND a."member_user_id" = OLD."user_id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "access_policy_unassigned_with_member_trigger"
BEFORE DELETE ON "public"."workspace_member"
FOR EACH ROW
EXECUTE FUNCTION "public"."access_policy_unassigned_with_member"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."access_policy_unassigned_with_key"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."access_policy_change" ("organization_id", "workspace_id", "policy_id", "kind", "before")
  SELECT w."organization_id", a."workspace_id", a."policy_id", 'unassigned',
         jsonb_build_object('memberUserId', NULL, 'keyId', a."key_id")
    FROM "public"."access_policy_assignment" a
    JOIN "public"."workspace" w ON w."id" = a."workspace_id"
   WHERE a."key_id" = OLD."id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "access_policy_unassigned_with_key_trigger"
BEFORE DELETE ON "public"."api_key"
FOR EACH ROW
EXECUTE FUNCTION "public"."access_policy_unassigned_with_key"();--> statement-breakpoint
-- a plan feature (owner, 2026-12-03): guardrails are in Business and Enterprise; staff change it at /admin/plans
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "id", 'guardrails', "id" IN ('business', 'enterprise') FROM "plan"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "plan_id", jsonb_build_object('features', jsonb_build_object('guardrails', "is_enabled"), 'source', 'migration 0092')
  FROM "plan_feature" WHERE "feature" = 'guardrails';
