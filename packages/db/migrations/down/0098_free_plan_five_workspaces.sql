-- Reverses 0098 (Free: five workspaces). Run by hand, then remove the 0098 row from drizzle.__drizzle_migrations.
-- Only where 0098 made the change (its history row says so) and the value is still the one it set. Workspaces
-- made meanwhile stay: the limit only stops new ones.
UPDATE "plan_feature" SET "is_enabled" = false
 WHERE "plan_id" = 'free' AND "feature" = 'workspaces'
   AND EXISTS (SELECT 1 FROM "plan_change" c WHERE c."plan_id" = 'free' AND c."after" ->> 'source' = 'migration 0098'
                  AND (c."before" -> 'features' ->> 'workspaces')::boolean = false)
   AND (SELECT "max_workspaces" FROM "plan" WHERE "id" = 'free') = 5;
UPDATE "plan" SET "max_workspaces" = 1
 WHERE "id" = 'free' AND "max_workspaces" = 5
   AND EXISTS (SELECT 1 FROM "plan_change" c WHERE c."plan_id" = 'free' AND c."after" ->> 'source' = 'migration 0098');
