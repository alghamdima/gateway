-- Owner, 2026-11-29: the platform keeps its days, weeks and months in Saudi time (staff may change the zone), as
-- the platform is in Saudi Arabia. Every key, workspace and member limit counts its window through the two functions
-- below, so redefining their bodies moves every limit at once; the ledger's created_at stays a UTC wall-clock time.
ALTER TABLE "account_settings" ADD COLUMN "time_zone" text DEFAULT 'Asia/Riyadh' NOT NULL;--> statement-breakpoint
ALTER TABLE "account_settings" ADD CONSTRAINT "account_settings_time_zone" CHECK ("account_settings"."time_zone" in ('Asia/Riyadh', 'UTC', 'Asia/Dubai', 'Asia/Kuwait', 'Asia/Bahrain', 'Asia/Qatar', 'Africa/Cairo'));--> statement-breakpoint
-- the credits plugin reads the zone through platform_time_zone() (runs as the caller)
GRANT SELECT ("id", "time_zone") ON "public"."account_settings" TO "gateway_ledger";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."platform_time_zone"()
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT coalesce((SELECT time_zone FROM public.account_settings WHERE id = 1), 'Asia/Riyadh')
$$;--> statement-breakpoint
-- `at` is still a UTC wall-clock time (now() AT TIME ZONE 'UTC', as created_at holds); the window is cut in the
-- platform's zone and returned as a UTC wall-clock time again, so every caller compares as before.
CREATE OR REPLACE FUNCTION "public"."key_limit_window_start"(reset text, at timestamp)
RETURNS timestamp
LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT CASE reset
    WHEN 'daily' THEN (date_trunc('day', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
    WHEN 'weekly' THEN (date_trunc('week', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
    WHEN 'monthly' THEN (date_trunc('month', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
    ELSE '-infinity'::timestamp
  END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."key_limit_window_end"(reset text, at timestamp)
RETURNS timestamp
LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  SELECT CASE reset
    WHEN 'daily' THEN ((date_trunc('day', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) + interval '1 day') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
    WHEN 'weekly' THEN ((date_trunc('week', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) + interval '1 week') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
    WHEN 'monthly' THEN ((date_trunc('month', (at AT TIME ZONE 'UTC') AT TIME ZONE public.platform_time_zone()) + interval '1 month') AT TIME ZONE public.platform_time_zone()) AT TIME ZONE 'UTC'
  END
$$;
