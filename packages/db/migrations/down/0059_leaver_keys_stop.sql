-- Reverses 0059 (a leaver's keys stop). Run by hand, then remove the 0059 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("stop_requested_at", "organization_id") ON "public"."api_key" FROM "gateway_ledger";
DROP TRIGGER "member_keys_stop_with_member_trigger" ON "public"."member";
DROP FUNCTION "public"."member_keys_stop_with_member"();
DROP INDEX "api_key_stop_requested_idx";
ALTER TABLE "api_key" DROP COLUMN "stop_requested_at";
-- 0057's trigger that removed a leaver's budgets is not restored: rerun 0057's function and trigger by hand if wanted
