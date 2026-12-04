-- SPEC C2: each hold and charge records the member it is attributed to, the key's creator when the hold
-- is taken, so budgets on a member can count it and a member's history survives the key. The ledger is
-- append-only: entries written before this stay without a member and are attributed through their key.
ALTER TABLE "credit_ledger_entry" ADD COLUMN "member_user_id" text;--> statement-breakpoint
ALTER TABLE "credit_reservation" ADD COLUMN "member_user_id" text;--> statement-breakpoint
CREATE INDEX "credit_ledger_entry_usage_member_createdAt_idx" ON "credit_ledger_entry" USING btree ("organization_id","member_user_id","created_at") WHERE "credit_ledger_entry"."kind" = 'usage' and "credit_ledger_entry"."member_user_id" is not null;--> statement-breakpoint
CREATE INDEX "credit_reservation_open_member_idx" ON "credit_reservation" USING btree ("organization_id","member_user_id") WHERE "credit_reservation"."settled_at" is null and "credit_reservation"."member_user_id" is not null;--> statement-breakpoint
-- The credits plugin reads a key's creator when it takes a hold.
GRANT SELECT ("created_by") ON "public"."api_key" TO "gateway_ledger";
