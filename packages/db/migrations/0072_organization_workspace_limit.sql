-- An organization's own workspace limit, set by staff (owner, 2026-11-30: "the plan allows 5, and I raise one
-- organization to 10 by hand"). A row replaces its plan's limit; null in it is no limit.
CREATE TABLE "organization_workspace_limit" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"max_workspaces" integer,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_workspace_limit_range" CHECK ("organization_workspace_limit"."max_workspaces" is null or "organization_workspace_limit"."max_workspaces" between 1 and 100000)
);
--> statement-breakpoint
ALTER TABLE "organization_workspace_limit" ADD CONSTRAINT "organization_workspace_limit_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;