-- The template's subscription plans and one-time orders (SPEC BILL-11, order A3). A new database
-- never creates them (0009 and 0015 no longer do); this drops them from an older one.
DROP TABLE IF EXISTS "order" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "subscription" CASCADE;--> statement-breakpoint
DROP TYPE IF EXISTS "public"."payment_status";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."subscription_status";
