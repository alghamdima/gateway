-- Owner, 2026-11-29: staff choose the brand colour, font and corner radius of the site and customer dashboard,
-- the mode a new visitor starts in, and optionally another colour for the admin. One row; each change recorded.
CREATE TABLE "appearance_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"color" text DEFAULT 'orange' NOT NULL,
	"font" text DEFAULT 'jakarta-kufi' NOT NULL,
	"radius" text DEFAULT 'medium' NOT NULL,
	"default_mode" text DEFAULT 'system' NOT NULL,
	"admin_color" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "appearance_settings_single_row" CHECK ("appearance_settings"."id" = 1),
	CONSTRAINT "appearance_settings_values" CHECK ("appearance_settings"."color" in ('orange', 'rose', 'red', 'yellow', 'gray', 'stone', 'green', 'blue', 'violet')
        and "appearance_settings"."font" in ('jakarta-kufi', 'plex', 'alexandria', 'readex', 'manrope-tajawal', 'geist-plex')
        and "appearance_settings"."radius" in ('none', 'small', 'medium', 'large', 'full')
        and "appearance_settings"."default_mode" in ('light', 'dark', 'system')
        and ("appearance_settings"."admin_color" is null or "appearance_settings"."admin_color" in ('orange', 'rose', 'red', 'yellow', 'gray', 'stone', 'green', 'blue', 'violet')))
);
--> statement-breakpoint
CREATE TABLE "appearance_settings_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "appearance_settings_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "appearance_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."reject_appearance_settings_change_change"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'appearance_settings_change is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "appearance_settings_change_append_only_trigger"
BEFORE UPDATE OR DELETE ON "public"."appearance_settings_change"
FOR EACH ROW
EXECUTE FUNCTION "public"."reject_appearance_settings_change_change"();
