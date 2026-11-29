-- Workspaces (SPEC B2, docs/platform/plans/workspaces.md): groups of keys in an organization or a
-- personal account, with members and budgets. The budgets are enforced by the credits plugin, which
-- reads them and records the workspace on every hold and charge.
CREATE TABLE "workspace" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"gateway_team_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "workspace_gatewayTeamId_unique" UNIQUE("gateway_team_id"),
	CONSTRAINT "workspace_organization_slug_unique" UNIQUE("organization_id","slug"),
	CONSTRAINT "workspace_name" CHECK (char_length("workspace"."name") between 1 and 100),
	CONSTRAINT "workspace_slug" CHECK (char_length("workspace"."slug") between 1 and 64 and "workspace"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "workspace_description" CHECK (char_length("workspace"."description") <= 500)
);
--> statement-breakpoint
CREATE TABLE "workspace_budget" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "workspace_budget_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" text NOT NULL,
	"window" text NOT NULL,
	"limit_micro_sar" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "workspace_budget_window_unique" UNIQUE("workspace_id","window"),
	CONSTRAINT "workspace_budget_window" CHECK ("workspace_budget"."window" in ('daily', 'weekly', 'monthly', 'lifetime')),
	CONSTRAINT "workspace_budget_limit_range" CHECK ("workspace_budget"."limit_micro_sar" between 1 and 4000000000000)
);
--> statement-breakpoint
CREATE TABLE "workspace_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "workspace_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_change_kind" CHECK ("workspace_change"."kind" in ('created', 'updated', 'deleted', 'member_added', 'member_removed', 'budget_set', 'budget_removed', 'key_moved'))
);
--> statement-breakpoint
CREATE TABLE "workspace_member" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"added_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_member_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "credit_ledger_entry" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "credit_reservation" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "gateway_team_id" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_budget" ADD CONSTRAINT "workspace_budget_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_one_default_idx" ON "workspace" USING btree ("organization_id") WHERE "workspace"."is_default";--> statement-breakpoint
CREATE INDEX "workspace_change_workspace_idx" ON "workspace_change" USING btree ("workspace_id","changed_at");--> statement-breakpoint
CREATE INDEX "workspace_change_organization_idx" ON "workspace_change" USING btree ("organization_id","changed_at");--> statement-breakpoint
CREATE INDEX "workspace_member_user_idx" ON "workspace_member" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_ledger_entry_usage_workspaceId_createdAt_idx" ON "credit_ledger_entry" USING btree ("workspace_id","created_at") WHERE "credit_ledger_entry"."kind" = 'usage' and "credit_ledger_entry"."workspace_id" is not null;--> statement-breakpoint
CREATE INDEX "credit_reservation_open_workspaceId_idx" ON "credit_reservation" USING btree ("workspace_id") WHERE "credit_reservation"."settled_at" is null and "credit_reservation"."workspace_id" is not null;--> statement-breakpoint
CREATE INDEX "api_key_workspaceId_idx" ON "api_key" USING btree ("workspace_id");;--> statement-breakpoint
-- Every organization and personal account has a Default workspace, every member is in it, and every
-- key starts there. The gateway team behind each workspace is made by the API on first use.
INSERT INTO "workspace" ("id", "organization_id", "name", "slug", "is_default")
SELECT replace(gen_random_uuid()::text, '-', ''), "id", 'Default', 'default', true FROM "organization";--> statement-breakpoint
INSERT INTO "workspace_member" ("workspace_id", "user_id")
SELECT w."id", m."user_id" FROM "member" m JOIN "workspace" w ON w."organization_id" = m."organization_id" AND w."is_default"
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "api_key" k SET "workspace_id" = w."id"
  FROM "workspace" w WHERE w."organization_id" = k."organization_id" AND w."is_default";--> statement-breakpoint
ALTER TABLE "api_key" ALTER COLUMN "workspace_id" SET NOT NULL;--> statement-breakpoint
INSERT INTO "workspace_change" ("organization_id", "workspace_id", "kind", "after")
SELECT "organization_id", "id", 'created', jsonb_build_object('name', "name", 'slug', "slug", 'source', 'migration 0050') FROM "workspace";--> statement-breakpoint
-- The same rules for every account made from now on, whichever code path makes it: a new
-- organization gets its Default workspace, a new member joins it, and a member who leaves is taken
-- out of every workspace of the organization.
CREATE OR REPLACE FUNCTION "public"."workspace_default_for_new_organization"()
RETURNS TRIGGER AS $$
DECLARE
  created_id text := replace(gen_random_uuid()::text, '-', '');
BEGIN
  INSERT INTO "public"."workspace" ("id", "organization_id", "name", "slug", "is_default")
  VALUES (created_id, NEW."id", 'Default', 'default', true);
  INSERT INTO "public"."workspace_change" ("organization_id", "workspace_id", "kind", "after")
  VALUES (NEW."id", created_id, 'created', jsonb_build_object('name', 'Default', 'slug', 'default'));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "workspace_default_for_new_organization_trigger"
AFTER INSERT ON "public"."organization"
FOR EACH ROW
EXECUTE FUNCTION "public"."workspace_default_for_new_organization"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."workspace_default_for_new_member"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."workspace_member" ("workspace_id", "user_id")
  SELECT "id", NEW."user_id" FROM "public"."workspace"
   WHERE "organization_id" = NEW."organization_id" AND "is_default"
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "workspace_default_for_new_member_trigger"
AFTER INSERT ON "public"."member"
FOR EACH ROW
EXECUTE FUNCTION "public"."workspace_default_for_new_member"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."workspace_members_leave_with_member"()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM "public"."workspace_member"
   WHERE "user_id" = OLD."user_id"
     AND "workspace_id" IN (SELECT "id" FROM "public"."workspace" WHERE "organization_id" = OLD."organization_id");
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "workspace_members_leave_with_member_trigger"
AFTER DELETE ON "public"."member"
FOR EACH ROW
EXECUTE FUNCTION "public"."workspace_members_leave_with_member"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_workspace_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'workspace_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "workspace_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."workspace_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_workspace_change_change"();--> statement-breakpoint
-- The credits plugin reads a key's workspace and the workspace's budgets when it takes a hold.
GRANT SELECT ("workspace_id") ON "public"."api_key" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("workspace_id", "window", "limit_micro_sar") ON "public"."workspace_budget" TO "gateway_ledger";
