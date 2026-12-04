-- Reverses 0056 (the member on each charge). Run by hand, then remove the 0056 row from drizzle.__drizzle_migrations.
REVOKE SELECT ("created_by") ON "public"."api_key" FROM "gateway_ledger";
DROP INDEX "credit_reservation_open_member_idx";
DROP INDEX "credit_ledger_entry_usage_member_createdAt_idx";
ALTER TABLE "credit_reservation" DROP COLUMN "member_user_id";
ALTER TABLE "credit_ledger_entry" DROP COLUMN "member_user_id";
