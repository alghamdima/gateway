-- docs/platform/plans/openrouter-alignment.md, row 8 (owner, 2026-12-04: as OpenRouter, whose pricing page gives
-- Free 5 workspaces, Pay as you go 5, Business 1,000, Enterprise custom). Free started at 1 (migration 0060), with
-- workspaces beyond Default switched off (migration 0051). It moves to 5, with the switch on, only where it still
-- holds that starting value: a number staff changed at /admin/plans is theirs and is kept, with their switch.
-- Standard and Business already start at OpenRouter's numbers; Enterprise has no limit until staff set one.
WITH moved AS (
  UPDATE "plan" SET "max_workspaces" = 5, "updated_at" = now()
   WHERE "id" = 'free' AND "max_workspaces" = 1
  RETURNING "id"
), switched AS (
  UPDATE "plan_feature" f SET "is_enabled" = true
    FROM moved
   WHERE f."plan_id" = moved."id" AND f."feature" = 'workspaces'
  RETURNING f."plan_id"
)
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', moved."id",
       jsonb_build_object('maxWorkspaces', 1, 'features', jsonb_build_object('workspaces',
         (SELECT f."is_enabled" FROM "plan_feature" f WHERE f."plan_id" = moved."id" AND f."feature" = 'workspaces'))),
       jsonb_build_object('maxWorkspaces', 5, 'features', jsonb_build_object('workspaces', true), 'source', 'migration 0098')
  FROM moved LEFT JOIN switched ON switched."plan_id" = moved."id";
