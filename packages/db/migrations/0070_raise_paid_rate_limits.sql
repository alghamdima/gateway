-- Owner, 2026-11-30: the paid plans' starting rate limits were tight beside OpenRouter, which sets none on paid
-- models. Standard goes to 600 requests a minute, Business to 50 a second and 3,000 a minute, Enterprise to 6,000 a
-- minute. Only a plan still on migration 0069's values is changed, so a limit staff set since then stays.
WITH raised AS (
  UPDATE "plan" p SET "requests_per_second" = v.rps, "requests_per_minute" = v.rpm
    FROM (VALUES ('standard', 10, 300, 10, 600), ('business', 30, 1000, 50, 3000), ('enterprise', 100, 3000, 100, 6000))
         AS v(id, old_rps, old_rpm, rps, rpm)
   WHERE p."id" = v.id AND p."requests_per_second" = v.old_rps AND p."requests_per_minute" = v.old_rpm
  RETURNING p."id", v.old_rps, v.old_rpm, v.rps, v.rpm, p."tokens_per_minute" AS tpm
)
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', "id",
       jsonb_build_object('requestsPerSecond', old_rps, 'requestsPerMinute', old_rpm, 'tokensPerMinute', tpm),
       jsonb_build_object('requestsPerSecond', rps, 'requestsPerMinute', rpm, 'tokensPerMinute', tpm, 'source', 'migration 0070')
  FROM raised;
