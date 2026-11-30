-- Management keys (KEYS-07, ORG-10; docs/platform/plans/management-keys.md; owner, 2026-11-30: as OpenRouter). A key
-- made through one belongs to the organization unless it names a member, so a key's creator may be empty.
CREATE TABLE "management_key" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"workspace_id" text,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"value_hash" text NOT NULL,
	"access" text NOT NULL,
	"expires_at" timestamp,
	"disabled_at" timestamp,
	"created_by" text NOT NULL,
	"last_used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "management_key_valueHash_unique" UNIQUE("value_hash"),
	CONSTRAINT "management_key_name" CHECK (char_length("management_key"."name") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "plan_feature" DROP CONSTRAINT "plan_feature_feature";--> statement-breakpoint
ALTER TABLE "api_key" ALTER COLUMN "created_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "created_by_management_key_id" text;--> statement-breakpoint
ALTER TABLE "management_key" ADD CONSTRAINT "management_key_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "management_key" ADD CONSTRAINT "management_key_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "management_key_organization_idx" ON "management_key" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_origin" CHECK ("api_key"."created_by" is not null or "api_key"."created_by_management_key_id" is not null);--> statement-breakpoint
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature" CHECK ("plan_feature"."feature" in ('dataPolicy', 'workspaces', 'workspaceBudgets', 'memberBudgets', 'keyLimits', 'managementKeys'));--> statement-breakpoint
-- a plan feature: each plan starts with it exactly where a key's own limit is (Standard and up as seeded);
-- staff change it at /admin/plans
INSERT INTO "plan_feature" ("plan_id", "feature", "is_enabled")
SELECT "plan_id", 'managementKeys', "is_enabled" FROM "plan_feature" WHERE "feature" = 'keyLimits'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "plan_id", jsonb_build_object('features', jsonb_build_object('managementKeys', "is_enabled"), 'source', 'migration 0073')
  FROM "plan_feature" WHERE "feature" = 'managementKeys';
