CREATE TABLE "catalog_blob" (
	"sha256" text PRIMARY KEY NOT NULL,
	"size" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_skill" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"repository" text NOT NULL,
	"path" text NOT NULL,
	"commit" text NOT NULL,
	"author" text NOT NULL,
	"licence" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"scripts" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_skill_repository_path_unique" UNIQUE("repository","path")
);
--> statement-breakpoint
ALTER TABLE "bag_version" ADD COLUMN "origins" jsonb DEFAULT '{}'::jsonb NOT NULL;