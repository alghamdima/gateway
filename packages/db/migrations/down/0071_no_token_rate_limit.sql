-- Reverses 0071: the plans get migration 0069's tokens a minute back, where they have none. Run by hand, then remove
-- the 0071 row from drizzle.__drizzle_migrations.
UPDATE "plan" p SET "tokens_per_minute" = v.tpm
  FROM (VALUES ('free', 100000::bigint), ('standard', 1000000::bigint), ('business', 4000000::bigint), ('enterprise', 10000000::bigint))
       AS v(id, tpm)
 WHERE p."id" = v.id AND p."tokens_per_minute" IS NULL;
