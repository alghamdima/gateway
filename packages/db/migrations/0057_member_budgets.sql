-- SPEC C2 (ORG-15): budgets per member, across all their keys in the organization (owner, 2026-11-29),
-- checked by the credits plugin at hold time; their history, append-only.
CREATE TABLE "member_budget" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "member_budget_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"window" text NOT NULL,
	"limit_micro_sar" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "member_budget_window_unique" UNIQUE("organization_id","user_id","window"),
	CONSTRAINT "member_budget_window" CHECK ("member_budget"."window" in ('daily', 'weekly', 'monthly', 'lifetime')),
	CONSTRAINT "member_budget_limit_range" CHECK ("member_budget"."limit_micro_sar" between 1 and 4000000000000)
);
--> statement-breakpoint
CREATE TABLE "member_budget_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "member_budget_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_budget_change_kind" CHECK ("member_budget_change"."kind" in ('budget_set', 'budget_removed'))
);
--> statement-breakpoint
ALTER TABLE "member_budget" ADD CONSTRAINT "member_budget_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_budget" ADD CONSTRAINT "member_budget_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_budget_change_member_idx" ON "member_budget_change" USING btree ("organization_id","user_id","changed_at");--> statement-breakpoint
-- A member who leaves takes their budgets with them; the history records it, made by the database.
CREATE OR REPLACE FUNCTION "public"."member_budgets_leave_with_member"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."member_budget_change" ("organization_id", "user_id", "kind", "before")
  SELECT "organization_id", "user_id", 'budget_removed',
         jsonb_build_object('window', "window", 'limitMicroSar', "limit_micro_sar")
    FROM "public"."member_budget"
   WHERE "organization_id" = OLD."organization_id" AND "user_id" = OLD."user_id";
  DELETE FROM "public"."member_budget"
   WHERE "organization_id" = OLD."organization_id" AND "user_id" = OLD."user_id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "member_budgets_leave_with_member_trigger"
AFTER DELETE ON "public"."member"
FOR EACH ROW
EXECUTE FUNCTION "public"."member_budgets_leave_with_member"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_member_budget_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'member_budget_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "member_budget_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."member_budget_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_member_budget_change_change"();--> statement-breakpoint
-- The credits plugin reads a member's budgets when it takes a hold.
GRANT SELECT ("organization_id", "user_id", "window", "limit_micro_sar") ON "public"."member_budget" TO "gateway_ledger";
