-- SPEC C2 (owner, 2026-11-29, as OpenRouter): when a member leaves an organization, by any path
-- (removed, leaving, account deleted), the keys they made there are disabled; an admin may enable
-- one again. Their member budgets are kept, so a key enabled again is still capped.
ALTER TABLE "api_key" ADD COLUMN "stop_requested_at" timestamp;--> statement-breakpoint
CREATE INDEX "api_key_stop_requested_idx" ON "api_key" USING btree ("stop_requested_at") WHERE "api_key"."stop_requested_at" is not null;--> statement-breakpoint
-- 0057 removed a leaver's budgets; they now stay
DROP TRIGGER "member_budgets_leave_with_member_trigger" ON "public"."member";--> statement-breakpoint
DROP FUNCTION "public"."member_budgets_leave_with_member"();--> statement-breakpoint
-- the leaver's enabled keys in that organization are marked; the app disables each in the gateway,
-- then here (keys/leavers.ts), and the credits plugin refuses a marked key meanwhile
CREATE OR REPLACE FUNCTION "public"."member_keys_stop_with_member"()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE "public"."api_key" SET "stop_requested_at" = now()
   WHERE "organization_id" = OLD."organization_id" AND "created_by" = OLD."user_id"
     AND "disabled_at" IS NULL AND "stop_requested_at" IS NULL;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "member_keys_stop_with_member_trigger"
AFTER DELETE ON "public"."member"
FOR EACH ROW
EXECUTE FUNCTION "public"."member_keys_stop_with_member"();--> statement-breakpoint
-- the credits plugin reads whether a key is to stop, and its organization to find its member's budgets
GRANT SELECT ("stop_requested_at", "organization_id") ON "public"."api_key" TO "gateway_ledger";
