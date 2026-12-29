ALTER TABLE "machine" ALTER COLUMN "parts_off" SET DEFAULT '{memory,plugins}'::text[];--> statement-breakpoint
-- Nobody has said yes to plugins on the machines that are there already.
UPDATE "machine" SET "parts_off" = array_append("parts_off", 'plugins') WHERE NOT ('plugins' = ANY("parts_off"));