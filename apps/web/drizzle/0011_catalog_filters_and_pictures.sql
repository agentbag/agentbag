CREATE TABLE "mcp_picture" (
	"url" text PRIMARY KEY NOT NULL,
	"type" text,
	"bytes" "bytea",
	"stale_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_catalog" ADD COLUMN "kinds" text[] GENERATED ALWAYS AS (array_remove(array[
          case when "mcp_catalog"."entry" @? '$.packages[*] ? (@.registryType == "npm")' then 'npm' end,
          case when "mcp_catalog"."entry" @? '$.packages[*] ? (@.registryType == "pypi")' then 'pypi' end,
          case when "mcp_catalog"."entry" @? '$.packages[*] ? (@.registryType == "oci")' then 'oci' end,
          case when "mcp_catalog"."entry" @? '$.remotes[*]' then 'remote' end,
          case when "mcp_catalog"."entry" @? '$.packages[*] ? (!(@.registryType == "npm" || @.registryType == "pypi" || @.registryType == "oci"))' then 'other' end
        ], null)) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_catalog" ADD COLUMN "targets" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_catalog" ADD COLUMN "picture_url" text;--> statement-breakpoint
ALTER TABLE "catalog_skill" ADD COLUMN "category" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
CREATE INDEX "mcp_catalog_targets_index" ON "mcp_catalog" USING gin ("targets");--> statement-breakpoint
-- What the servers start and their pictures are only in the registry's own list,
-- so the next copy reads all of it once more.
UPDATE "mcp_catalog_copy" SET "whole_at" = '1970-01-01T00:00:00Z';
