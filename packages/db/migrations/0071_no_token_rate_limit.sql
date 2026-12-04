-- Owner, 2026-11-30: tokens a minute as OpenRouter's, which publishes no token limit on any plan (its limits are
-- requests a minute and a day on free models, none on paid ones). The plans start with no token limit; staff can
-- still set one at /admin/plans. Only a plan still on migration 0069's value is changed.
WITH lifted AS (
  UPDATE "plan" p SET "tokens_per_minute" = NULL
    FROM (VALUES ('free', 100000::bigint), ('standard', 1000000::bigint), ('business', 4000000::bigint), ('enterprise', 10000000::bigint))
         AS v(id, old_tpm)
   WHERE p."id" = v.id AND p."tokens_per_minute" = v.old_tpm
  RETURNING p."id", p."requests_per_second" AS rps, p."requests_per_minute" AS rpm, v.old_tpm
)
INSERT INTO "plan_change" ("kind", "plan_id", "before", "after")
SELECT 'plan_updated', "id",
       jsonb_build_object('requestsPerSecond', rps, 'requestsPerMinute', rpm, 'tokensPerMinute', old_tpm),
       jsonb_build_object('requestsPerSecond', rps, 'requestsPerMinute', rpm, 'tokensPerMinute', NULL, 'source', 'migration 0071')
  FROM lifted;
