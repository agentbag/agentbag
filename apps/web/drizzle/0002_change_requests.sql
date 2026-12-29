ALTER TABLE "bag_change" ADD COLUMN "request_hash" text;--> statement-breakpoint
ALTER TABLE "bag_change" ADD COLUMN "stored_bytes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "bag_change_account_id_stored_bytes_idx" ON "bag_change" USING btree ("account_id","stored_bytes");