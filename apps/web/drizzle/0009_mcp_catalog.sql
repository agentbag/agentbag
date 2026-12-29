CREATE TABLE "mcp_catalog" (
	"name" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"version" text NOT NULL,
	"publisher" text NOT NULL,
	"publisher_key" text NOT NULL,
	"repository_url" text,
	"website_url" text,
	"entry" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"copied_at" timestamp with time zone NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', regexp_replace("mcp_catalog"."title" || ' ' || split_part("mcp_catalog"."name", '/', 2) || ' ' || "mcp_catalog"."publisher_key", '[^[:alnum:]]+', ' ', 'g')), 'A') ||
          setweight(to_tsvector('simple', regexp_replace("mcp_catalog"."description", '[^[:alnum:]]+', ' ', 'g')), 'C')) STORED NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_catalog_copy" (
	"registry_url" text PRIMARY KEY NOT NULL,
	"up_to" timestamp with time zone NOT NULL,
	"whole_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mcp_catalog_search_index" ON "mcp_catalog" USING gin ("search");--> statement-breakpoint
CREATE INDEX "mcp_catalog_updated_at_index" ON "mcp_catalog" USING btree ("updated_at");