ALTER TABLE "membership" ADD COLUMN "plan" text DEFAULT 'pro' NOT NULL;--> statement-breakpoint
ALTER TABLE "membership" ADD COLUMN "next_plan" text;