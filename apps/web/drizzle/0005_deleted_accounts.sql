CREATE TABLE "deleted_account" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deleted_account_account_hash_unique" UNIQUE("account_hash")
);
