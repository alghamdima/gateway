-- Reverses 0067 (appearance settings). Run by hand, then remove the 0067 row from drizzle.__drizzle_migrations.
DROP TRIGGER IF EXISTS "appearance_settings_change_append_only_trigger" ON "public"."appearance_settings_change";
DROP FUNCTION IF EXISTS "public"."reject_appearance_settings_change_change"();
DROP TABLE IF EXISTS "appearance_settings_change";
DROP TABLE IF EXISTS "appearance_settings";
