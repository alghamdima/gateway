-- A failed attempt is never charged (owner, 2026-11-29, SPEC D7, as OpenRouter). When the provider
-- billed for it anyway, the hold records that provider cost so reconciliation, which compares with the
-- cost the gateway logged, still balances, and the cost the platform carries is visible.
ALTER TABLE "credit_reservation" ADD COLUMN "uncharged_cost_micro_usd" bigint;--> statement-breakpoint
ALTER TABLE "credit_reservation" ADD CONSTRAINT "credit_reservation_uncharged_cost_positive" CHECK ("credit_reservation"."uncharged_cost_micro_usd" is null or "credit_reservation"."uncharged_cost_micro_usd" > 0);--> statement-breakpoint
-- the gateway's ledger role closes a hold with it: one more column it may update, nothing else
GRANT UPDATE ("uncharged_cost_micro_usd") ON "public"."credit_reservation" TO "gateway_ledger";
