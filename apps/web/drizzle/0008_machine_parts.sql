ALTER TABLE "machine" ADD COLUMN "parts_off" text[] DEFAULT '{memory}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "part_reports" jsonb;