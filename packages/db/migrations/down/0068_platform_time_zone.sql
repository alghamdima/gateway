-- Reverses 0068 (platform time zone): limit windows go back to UTC. Run by hand, then remove the 0068 row from
-- drizzle.__drizzle_migrations.
CREATE OR REPLACE FUNCTION "public"."key_limit_window_start"(reset text, at timestamp)
RETURNS timestamp LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE reset WHEN 'daily' THEN date_trunc('day', at) WHEN 'weekly' THEN date_trunc('week', at) WHEN 'monthly' THEN date_trunc('month', at) ELSE '-infinity'::timestamp END $$;
CREATE OR REPLACE FUNCTION "public"."key_limit_window_end"(reset text, at timestamp)
RETURNS timestamp LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT CASE reset WHEN 'daily' THEN date_trunc('day', at) + interval '1 day' WHEN 'weekly' THEN date_trunc('week', at) + interval '1 week' WHEN 'monthly' THEN date_trunc('month', at) + interval '1 month' END $$;
DROP FUNCTION IF EXISTS "public"."platform_time_zone"();
REVOKE SELECT ("id", "time_zone") ON "public"."account_settings" FROM "gateway_ledger";
ALTER TABLE "account_settings" DROP CONSTRAINT "account_settings_time_zone";
ALTER TABLE "account_settings" DROP COLUMN "time_zone";
