CREATE TABLE "unclaimed_membership" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"whop_membership_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unclaimed_membership_whop_membership_id_unique" UNIQUE("whop_membership_id")
);
--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "type" text;--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "whop_membership_id" text;--> statement-breakpoint
-- Written by hand: what the stored bodies said, before they go.
UPDATE "webhook_event" SET
  "type" = coalesce("payload"->>'type', ''),
  "whop_membership_id" = CASE
    WHEN "payload"->>'type' IN ('membership.activated', 'membership.updated')
    THEN "payload"->'data'->>'id'
  END;--> statement-breakpoint
ALTER TABLE "webhook_event" ALTER COLUMN "type" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_event" DROP COLUMN "payload";