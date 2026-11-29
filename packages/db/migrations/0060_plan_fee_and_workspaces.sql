-- SPEC C3 (PLANS-02, PLANS-04): a top-up fee and a workspace limit per plan, staff-set at /admin/plans.
-- Starting values as OpenRouter (owner, 2026-11-29): Business 8% with the default minimum; Standard, Free and
-- Enterprise follow the platform default (Free moves to Standard with its first top-up, Enterprise customers
-- get their own fee). Workspaces: Free 1, Standard 5, Business 1,000, Enterprise no limit. A top-up records
-- "plan" as its fee's source when the plan set it.
ALTER TABLE "credit_ledger_entry" DROP CONSTRAINT "credit_ledger_entry_topup_fee";--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "topup_fee_bps" integer;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "topup_fee_min_micro_sar" bigint;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "max_workspaces" integer;--> statement-breakpoint
ALTER TABLE "credit_ledger_entry" ADD CONSTRAINT "credit_ledger_entry_topup_fee" CHECK (("credit_ledger_entry"."topup_fee_bps" is null and "credit_ledger_entry"."topup_fee_min_micro_sar" is null and "credit_ledger_entry"."topup_fee_source" is null) or ("credit_ledger_entry"."kind" = 'top_up' and "credit_ledger_entry"."topup_fee_bps" >= 0 and "credit_ledger_entry"."topup_fee_min_micro_sar" >= 0 and "credit_ledger_entry"."topup_fee_source" in ('default', 'plan', 'organization', 'promo')));--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_topup_fee" CHECK (("plan"."topup_fee_bps" is null or "plan"."topup_fee_bps" between 0 and 10000)
        and ("plan"."topup_fee_min_micro_sar" is null or "plan"."topup_fee_min_micro_sar" between 0 and 400000000));--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_max_workspaces" CHECK ("plan"."max_workspaces" is null or "plan"."max_workspaces" between 1 and 100000);--> statement-breakpoint
UPDATE "plan" SET "topup_fee_bps" = 800, "topup_fee_min_micro_sar" = (SELECT "topup_fee_min_micro_sar" FROM "pricing_settings" LIMIT 1)
 WHERE "id" = 'business';--> statement-breakpoint
UPDATE "plan" SET "max_workspaces" = CASE "id" WHEN 'free' THEN 1 WHEN 'standard' THEN 5 WHEN 'business' THEN 1000 END;--> statement-breakpoint
INSERT INTO "plan_change" ("kind", "plan_id", "after")
SELECT 'plan_updated', "id", jsonb_build_object('topupFeeBps', "topup_fee_bps", 'topupFeeMinMicroSar', "topup_fee_min_micro_sar",
       'maxWorkspaces', "max_workspaces", 'source', 'migration 0060')
  FROM "plan";
