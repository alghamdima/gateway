-- Plans (SPEC B3, PLANS-01, PLANS-05; docs/platform/plans/plans-foundation.md). Four fixed plans,
-- what each includes, the plan every account is on, and their history. Every account starts on
-- Standard (owner, 2026-11-29); Free includes none of the switched features, as OpenRouter's.
CREATE TABLE "account_plan" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "account_plan_note" CHECK (char_length("account_plan"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "plan" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"sort_order" smallint NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "plan_id" CHECK ("plan"."id" in ('free', 'standard', 'business', 'enterprise')),
	CONSTRAINT "plan_name" CHECK (char_length("plan"."name") between 1 and 50),
	CONSTRAINT "plan_description" CHECK (char_length("plan"."description") <= 500)
);
--> statement-breakpoint
CREATE TABLE "plan_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "plan_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"plan_id" text,
	"organization_id" text,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_change_kind" CHECK ("plan_change"."kind" in ('plan_updated', 'default_changed', 'account_moved'))
);
--> statement-breakpoint
CREATE TABLE "plan_feature" (
	"plan_id" text NOT NULL,
	"feature" text NOT NULL,
	"is_enabled" boolean NOT NULL,
	CONSTRAINT "plan_feature_plan_id_feature_pk" PRIMARY KEY("plan_id","feature"),
	CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'keyLimits'))
);
--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_plan" ADD CONSTRAINT "account_plan_plan_id_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_plan_id_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_plan_plan_idx" ON "account_plan" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_one_default_idx" ON "plan" USING btree ("is_default") WHERE "plan"."is_default";--> statement-breakpoint
CREATE INDEX "plan_change_plan_idx" ON "plan_change" USING btree ("plan_id","changed_at");--> statement-breakpoint
CREATE INDEX "plan_change_organization_idx" ON "plan_change" USING btree ("organization_id","changed_at");--> statement-breakpoint
INSERT INTO "plan" ("id", "name", "description", "sort_order", "is_default") VALUES
  ('free', 'Free', 'Free models only, to try the platform.', 1, false),
  ('standard', 'Standard', 'Pay as you go, with spend controls, workspaces and data policy.', 2, true),
  ('business', 'Business', 'For teams that need more control.', 3, false),
  ('enterprise', 'Enterprise', 'Custom terms for large organizations.', 4, false);--> statement-breakpoint
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT p."id", f."feature", p."id" <> 'free'
  FROM "plan" p CROSS JOIN (VALUES ('dataPolicy'), ('workspaces'), ('workspaceBudgets'), ('keyLimits')) AS f("feature");--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "id", jsonb_build_object('name', "name", 'source', 'migration 0051') FROM "plan";--> statement-breakpoint
INSERT INTO "account_plan" ("organization_id", "plan_id") SELECT "id", 'standard' FROM "organization";--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "organization_id", "after")
SELECT 'account_moved', 'standard', "organization_id", jsonb_build_object('planId', 'standard', 'source', 'migration 0051') FROM "account_plan";--> statement-breakpoint
-- Every account made from now on starts on the starting plan, whichever code path makes it.
CREATE OR REPLACE FUNCTION "public"."account_plan_for_new_organization"()
RETURNS TRIGGER AS $$
DECLARE
  starting text;
BEGIN
  SELECT "id" INTO STRICT starting FROM "public"."plan" WHERE "is_default";
  INSERT INTO "public"."account_plan" ("organization_id", "plan_id") VALUES (NEW."id", starting);
  INSERT INTO "public"."plan_change" ("kind", "plan_id", "organization_id", "after")
  VALUES ('account_moved', starting, NEW."id", jsonb_build_object('planId', starting, 'source', 'new account'));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "account_plan_for_new_organization_trigger"
AFTER INSERT ON "public"."organization"
FOR EACH ROW
EXECUTE FUNCTION "public"."account_plan_for_new_organization"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_plan_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'plan_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "plan_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."plan_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_plan_change_change"();
