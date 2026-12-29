ALTER TABLE "machine" ADD COLUMN "agents_off" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "agent_reports" jsonb;