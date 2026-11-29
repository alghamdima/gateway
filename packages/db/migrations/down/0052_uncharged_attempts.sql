-- Reverses 0052 (uncharged attempts, SPEC D7). Run by hand, then remove the 0052 row from
-- drizzle.__drizzle_migrations. Revert the gateway first: its settlement writes the column.
REVOKE UPDATE ("uncharged_cost_micro_usd") ON "public"."credit_reservation" FROM "gateway_ledger";
ALTER TABLE "credit_reservation" DROP CONSTRAINT "credit_reservation_uncharged_cost_positive";
ALTER TABLE "credit_reservation" DROP COLUMN "uncharged_cost_micro_usd";
