-- Reverses 0092 (model and provider access policies). Run by hand, then remove the 0092 row from
-- drizzle.__drizzle_migrations. Push every key's access again afterwards (the data policy job),
-- so no key keeps a list an access policy narrowed.
DROP TABLE "access_policy_assignment";
DROP TABLE "access_policy_sync";
DROP TABLE "access_policy_change";
DROP FUNCTION "public"."reject_access_policy_change_change"();
DROP TABLE "access_policy";
