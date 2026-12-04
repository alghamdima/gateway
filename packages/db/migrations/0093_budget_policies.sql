CREATE TABLE "budget_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"limit_micro_sar" bigint NOT NULL,
	"reset_interval" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_policy_workspace_name_unique" UNIQUE("workspace_id","name"),
	CONSTRAINT "budget_policy_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "budget_policy_name" CHECK (char_length("budget_policy"."name") between 1 and 200),
	CONSTRAINT "budget_policy_limit_range" CHECK ("budget_policy"."limit_micro_sar" between 0 and 4000000000000),
	CONSTRAINT "budget_policy_reset_interval" CHECK ("budget_policy"."reset_interval" in ('daily', 'weekly', 'monthly'))
);
--> statement-breakpoint
CREATE TABLE "budget_policy_assignment" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "budget_policy_assignment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"member_user_id" text,
	"key_id" text,
	"assigned_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_policy_assignment_subject_unique" UNIQUE NULLS NOT DISTINCT("workspace_id","member_user_id","key_id"),
	CONSTRAINT "budget_policy_assignment_one_subject" CHECK (num_nonnulls("budget_policy_assignment"."member_user_id", "budget_policy_assignment"."key_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "budget_policy_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "budget_policy_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"changed_by" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_policy_change_kind" CHECK ("budget_policy_change"."kind" in ('created', 'updated', 'deleted', 'assigned', 'unassigned'))
);
--> statement-breakpoint
ALTER TABLE "budget_policy" ADD CONSTRAINT "budget_policy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_policy_assignment" ADD CONSTRAINT "budget_policy_assignment_key_id_api_key_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_policy_assignment" ADD CONSTRAINT "budget_policy_assignment_policy_fk" FOREIGN KEY ("policy_id","workspace_id") REFERENCES "public"."budget_policy"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_policy_assignment" ADD CONSTRAINT "budget_policy_assignment_member_fk" FOREIGN KEY ("workspace_id","member_user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budget_policy_assignment_policy_idx" ON "budget_policy_assignment" USING btree ("policy_id");--> statement-breakpoint
CREATE INDEX "budget_policy_assignment_key_idx" ON "budget_policy_assignment" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "budget_policy_change_workspace_idx" ON "budget_policy_change" USING btree ("workspace_id","changed_at");--> statement-breakpoint
CREATE INDEX "budget_policy_change_organization_idx" ON "budget_policy_change" USING btree ("organization_id","changed_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_budget_policy_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'budget_policy_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "budget_policy_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."budget_policy_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_budget_policy_change_change"();--> statement-breakpoint
-- An assignment that goes with its subject is in the history too, by whatever path the subject went
-- (as access policies, migration 0092): a member who left the organization or was taken out of the
-- workspace, a key that was deleted. changed_by is null: the database did it.
CREATE OR REPLACE FUNCTION "public"."budget_policy_unassigned_with_member"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."budget_policy_change" ("organization_id", "workspace_id", "policy_id", "kind", "before")
  SELECT w."organization_id", a."workspace_id", a."policy_id", 'unassigned',
         jsonb_build_object('memberUserId', a."member_user_id", 'keyId', NULL)
    FROM "public"."budget_policy_assignment" a
    JOIN "public"."workspace" w ON w."id" = a."workspace_id"
   WHERE a."workspace_id" = OLD."workspace_id" AND a."member_user_id" = OLD."user_id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "budget_policy_unassigned_with_member_trigger"
BEFORE DELETE ON "public"."workspace_member"
FOR EACH ROW
EXECUTE FUNCTION "public"."budget_policy_unassigned_with_member"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."budget_policy_unassigned_with_key"()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO "public"."budget_policy_change" ("organization_id", "workspace_id", "policy_id", "kind", "before")
  SELECT w."organization_id", a."workspace_id", a."policy_id", 'unassigned',
         jsonb_build_object('memberUserId', NULL, 'keyId', a."key_id")
    FROM "public"."budget_policy_assignment" a
    JOIN "public"."workspace" w ON w."id" = a."workspace_id"
   WHERE a."key_id" = OLD."id";
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "budget_policy_unassigned_with_key_trigger"
BEFORE DELETE ON "public"."api_key"
FOR EACH ROW
EXECUTE FUNCTION "public"."budget_policy_unassigned_with_key"();--> statement-breakpoint
-- The one definition of which budget policies apply to a key and what each has spent: the credits plugin
-- decides a hold with it (apps/gateway/plugins/credits/store.go) and GET /api/v1/key shows it, so the two
-- cannot disagree. A budget is never a pool. The workspace default gives the key's member (its creator,
-- while they are a member of the workspace) a count of their own and the key a count of its own; the
-- member's policy counts the member, the key's policy counts the key. A member's count is what their keys
-- spent in this workspace; a key's count is what the key spent in this workspace too (a policy is a
-- workspace's, so what a key spent before it was moved here is not counted). Spend is the usage charged in the
-- policy's current window (key_limit_window_start, cut in the platform's time zone) plus what open holds
-- may still spend, as a key's limit counts it. resets_at is a UTC wall-clock time, as created_at holds.
CREATE OR REPLACE FUNCTION "public"."budget_policies_of_key"(text)
RETURNS TABLE ("scope" text, "limit_micro_sar" bigint, "reset_interval" text, "spent_micro_sar" bigint, "resets_at" timestamp)
LANGUAGE sql STABLE
AS $$
  WITH k AS (
    SELECT k.id, k.virtual_key_id, k.organization_id, k.workspace_id,
           (SELECT m.user_id FROM public.workspace_member m
             WHERE m.workspace_id = k.workspace_id AND m.user_id = k.created_by) AS member
      FROM public.api_key k
     WHERE k.virtual_key_id = $1
  ), b AS (
    SELECT s.scope, s.counts_member, p.limit_micro_sar, p.reset_interval,
           public.key_limit_window_start(p.reset_interval, now() AT TIME ZONE 'UTC') AS window_start,
           k.virtual_key_id, k.organization_id, k.workspace_id, k.member
      FROM k
      JOIN public.budget_policy_assignment a ON a.workspace_id = k.workspace_id
      JOIN public.budget_policy p ON p.id = a.policy_id
      JOIN (VALUES ('workspace_default_member', true), ('workspace_default_key', false),
                   ('member', true), ('key', false)) AS s(scope, counts_member)
        ON CASE s.scope
             WHEN 'workspace_default_member' THEN a.member_user_id IS NULL AND a.key_id IS NULL AND k.member IS NOT NULL
             WHEN 'workspace_default_key' THEN a.member_user_id IS NULL AND a.key_id IS NULL
             WHEN 'member' THEN a.member_user_id = k.member
             ELSE a.key_id = k.id
           END
  )
  SELECT b.scope, b.limit_micro_sar, b.reset_interval,
         (CASE WHEN b.counts_member THEN
            coalesce((SELECT -sum(e.amount) FROM public.credit_ledger_entry e
                       WHERE e.organization_id = b.organization_id AND e.member_user_id = b.member
                         AND e.workspace_id = b.workspace_id AND e.kind = 'usage'
                         AND e.created_at >= b.window_start), 0)
            + coalesce((SELECT sum(r.amount) FROM public.credit_reservation r
                         WHERE r.organization_id = b.organization_id AND r.member_user_id = b.member
                           AND r.workspace_id = b.workspace_id AND r.settled_at IS NULL), 0)
          ELSE
            coalesce((SELECT -sum(e.amount) FROM public.credit_ledger_entry e
                       WHERE e.virtual_key_id = b.virtual_key_id AND e.workspace_id = b.workspace_id
                         AND e.kind = 'usage' AND e.created_at >= b.window_start), 0)
            + coalesce((SELECT sum(r.amount) FROM public.credit_reservation r
                         WHERE r.virtual_key_id = b.virtual_key_id AND r.workspace_id = b.workspace_id
                           AND r.settled_at IS NULL), 0)
          END)::bigint,
         public.key_limit_window_end(b.reset_interval, now() AT TIME ZONE 'UTC')
    FROM b
$$;--> statement-breakpoint
-- the credits plugin reads which policies apply to a key and their limits (the function runs as the caller)
GRANT SELECT ("id") ON "public"."api_key" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("workspace_id", "user_id") ON "public"."workspace_member" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("id", "limit_micro_sar", "reset_interval") ON "public"."budget_policy" TO "gateway_ledger";--> statement-breakpoint
GRANT SELECT ("workspace_id", "policy_id", "member_user_id", "key_id") ON "public"."budget_policy_assignment" TO "gateway_ledger";
