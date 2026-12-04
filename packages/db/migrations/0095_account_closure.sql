ALTER TYPE "public"."credit_entry_kind" ADD VALUE IF NOT EXISTS 'closure';--> statement-breakpoint
-- An account is deleted with its organization (the cascade), whoever deletes it: its owner, staff, or a
-- user's own deletion for their personal account (ADR 0020). The ledger closes in the same transaction:
-- one closure entry takes the organization's entries, which are never deleted, to a sum of zero (credit
-- left is forfeited, a debt written off), so the daily reconciliation reports nothing. Refused while a
-- request is in flight (a held amount or an open hold): it has yet to be charged.
-- The row is locked before a BEFORE DELETE trigger runs, so no credit or charge lands between this and
-- the delete, and the entries are summed under that lock: what is closed is the ledger itself, not the
-- cached balance. The entry names no lot: what was left of the lots is spent by it as by any debit
-- (credits/lots.ts), and a positive closure pays the debt. Neither ledger trigger acts on it: the role is
-- never gateway_ledger (it cannot delete), and credit_account_bought counts only top-ups and refunds, so
-- nothing writes to the account being deleted. The key holds the organization: a second closure of the
-- same organization fails, loudly.
CREATE OR REPLACE FUNCTION "public"."close_credit_account"()
RETURNS TRIGGER AS $$
DECLARE
  ledger bigint;
BEGIN
  IF OLD."held" <> 0 OR EXISTS (
    SELECT 1 FROM "public"."credit_reservation" r
     WHERE r."organization_id" = OLD."organization_id" AND r."settled_at" IS NULL
  ) THEN
    RAISE EXCEPTION 'credit_account of % has a request in flight: it cannot be deleted', OLD."organization_id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT coalesce(sum(e."amount"), 0) INTO ledger
    FROM "public"."credit_ledger_entry" e WHERE e."organization_id" = OLD."organization_id";
  IF ledger <> 0 THEN
    INSERT INTO "public"."credit_ledger_entry" ("id", "organization_id", "amount", "kind", "idempotency_key", "metadata")
    VALUES (gen_random_uuid()::text, OLD."organization_id", -ledger, 'closure',
            'closure:' || OLD."organization_id",
            jsonb_build_object('reason', 'account_deleted', 'balanceMicroSar', ledger));
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "credit_account_close_trigger"
BEFORE DELETE ON "public"."credit_account"
FOR EACH ROW
EXECUTE FUNCTION "public"."close_credit_account"();
