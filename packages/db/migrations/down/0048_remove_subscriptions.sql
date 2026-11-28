-- Reverses 0048 (the template's subscriptions, SPEC BILL-11). Run by hand, then remove the 0048
-- row from drizzle.__drizzle_migrations. The rows the tables held are not restored: nothing in the
-- product reads them, and they were empty on staging when they were dropped.
CREATE TYPE "public"."subscription_status" AS ENUM('active', 'canceled', 'incomplete', 'incomplete_expired', 'past_due', 'paused', 'trialing', 'unpaid');
CREATE TYPE "public"."payment_status" AS ENUM('pending', 'succeeded', 'failed');
CREATE TABLE "order" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL REFERENCES "public"."customer"("id") ON DELETE cascade,
	"external_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"status" "payment_status" NOT NULL,
	"store" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "order_externalId_store_unique" UNIQUE("external_id","store")
);
CREATE INDEX "order_customerId_idx" ON "order" USING btree ("customer_id");
CREATE TABLE "subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL REFERENCES "public"."customer"("id") ON DELETE cascade,
	"external_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"status" "subscription_status" NOT NULL,
	"store" text NOT NULL,
	"period_starts_at" timestamp NOT NULL,
	"period_ends_at" timestamp NOT NULL,
	"trial_starts_at" timestamp,
	"trial_ends_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "subscription_externalId_store_unique" UNIQUE("external_id","store")
);
CREATE INDEX "subscription_customerId_idx" ON "subscription" USING btree ("customer_id");
