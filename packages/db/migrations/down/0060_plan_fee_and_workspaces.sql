-- Reverses 0060 (fee and workspace limit per plan). Run by hand, then remove the 0060 row from drizzle.__drizzle_migrations.
-- Refused while a top-up recorded the "plan" source: those entries are history (the ledger is append-only).
ALTER TABLE "plan" DROP CONSTRAINT "plan_max_workspaces";
ALTER TABLE "plan" DROP CONSTRAINT "plan_topup_fee";
ALTER TABLE "credit_ledger_entry" DROP CONSTRAINT "credit_ledger_entry_topup_fee";
ALTER TABLE "credit_ledger_entry" ADD CONSTRAINT "credit_ledger_entry_topup_fee" CHECK (("topup_fee_bps" is null and "topup_fee_min_micro_sar" is null and "topup_fee_source" is null) or ("kind" = 'top_up' and "topup_fee_bps" >= 0 and "topup_fee_min_micro_sar" >= 0 and "topup_fee_source" in ('default', 'organization', 'promo')));
ALTER TABLE "plan" DROP COLUMN "max_workspaces";
ALTER TABLE "plan" DROP COLUMN "topup_fee_min_micro_sar";
ALTER TABLE "plan" DROP COLUMN "topup_fee_bps";
