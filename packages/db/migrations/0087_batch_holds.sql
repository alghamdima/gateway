ALTER TABLE "credit_reservation" ADD COLUMN "batch_request_id" text;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "batch_hold_hours" integer DEFAULT 48 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "batch_max_requests" integer DEFAULT 50000 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD COLUMN "batch_keep_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_reservation_batchRequestId_idx" ON "credit_reservation" USING btree ("batch_request_id") WHERE "credit_reservation"."batch_request_id" is not null;--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_batch_hold_hours_range" CHECK ("catalog_settings"."batch_hold_hours" between 25 and 720);--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_batch_max_requests_range" CHECK ("catalog_settings"."batch_max_requests" between 1 and 1000000);--> statement-breakpoint
ALTER TABLE "catalog_settings" ADD CONSTRAINT "catalog_settings_batch_keep_days_range" CHECK ("catalog_settings"."batch_keep_days" between 1 and 365);--> statement-breakpoint
GRANT SELECT ("batch_hold_hours", "batch_max_requests") ON "public"."catalog_settings" TO "gateway_ledger";--> statement-breakpoint
GRANT UPDATE ("batch_request_id") ON "public"."credit_reservation" TO "gateway_ledger";
