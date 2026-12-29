import { type SQL, sql } from "drizzle-orm"
import { customType, index, jsonb, pgTable, text } from "drizzle-orm/pg-core"
import type { CatalogEntry, RunKind } from "../../../lib/mcp-catalog.ts"
import { bytea, moment } from "./columns.ts"

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" })

/**
 * Our copy of the MCP Registry: the newest version of each active server. All of
 * it was written by strangers.
 */
export const mcpCatalog = pgTable(
  "mcp_catalog",
  {
    /** The registry's name, such as `com.example/weather`. */
    name: text("name").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    version: text("version").notNull(),
    /** Who the registry let publish it: a domain, or `github.com/<name>`. */
    publisher: text("publisher").notNull(),
    /** The publisher in one lower case word: `stripe` for `mcp.stripe.com`. */
    publisherKey: text("publisher_key").notNull(),
    repositoryUrl: text("repository_url"),
    websiteUrl: text("website_url"),
    entry: jsonb("entry").$type<CatalogEntry>().notNull(),
    /** When the registry last changed it. */
    updatedAt: moment("updated_at").notNull(),
    copiedAt: moment("copied_at").notNull(),
    /** How it runs, as `kindsOf` says it. */
    kinds: text("kinds")
      .array()
      .$type<RunKind[]>()
      .notNull()
      .generatedAlwaysAs(
        (): SQL => sql`array_remove(array[
          case when ${mcpCatalog.entry} @? '$.packages[*] ? (@.registryType == "npm")' then 'npm' end,
          case when ${mcpCatalog.entry} @? '$.packages[*] ? (@.registryType == "pypi")' then 'pypi' end,
          case when ${mcpCatalog.entry} @? '$.packages[*] ? (@.registryType == "oci")' then 'oci' end,
          case when ${mcpCatalog.entry} @? '$.remotes[*]' then 'remote' end,
          case when ${mcpCatalog.entry} @? '$.packages[*] ? (!(@.registryType == "npm" || @.registryType == "pypi" || @.registryType == "oci"))' then 'other' end
        ], null)`
      ),
    /** What `targetsOf` says, to find the servers that a bag has. */
    targets: text("targets").array().notNull().default([]),
    /** Where its picture is. The browser is never sent there. */
    pictureUrl: text("picture_url"),
    // The parser of PostgreSQL would take "weather-mcp" for a host name or a
    // word with a hyphen, so everything but letters and digits is a gap.
    search: tsvector("search")
      .notNull()
      .generatedAlwaysAs(
        (): SQL => sql`
          setweight(to_tsvector('simple', regexp_replace(${mcpCatalog.title} || ' ' || split_part(${mcpCatalog.name}, '/', 2) || ' ' || ${mcpCatalog.publisherKey}, '[^[:alnum:]]+', ' ', 'g')), 'A') ||
          setweight(to_tsvector('simple', regexp_replace(${mcpCatalog.description}, '[^[:alnum:]]+', ' ', 'g')), 'C')`
      ),
  },
  (table) => [
    index("mcp_catalog_search_index").using("gin", table.search),
    index("mcp_catalog_updated_at_index").on(table.updatedAt),
    index("mcp_catalog_targets_index").using("gin", table.targets),
  ]
)

/**
 * Pictures of servers, read once from where their makers put them and then
 * served from here. A row without bytes says that there is none we can use.
 */
export const mcpPicture = pgTable("mcp_picture", {
  url: text("url").primaryKey(),
  type: text("type"),
  bytes: bytea("bytes"),
  /** When it is read again. */
  staleAt: moment("stale_at").notNull(),
})

/** How far the copy of a registry goes. One row for the registry in use. */
export const mcpCatalogCopy = pgTable("mcp_catalog_copy", {
  registryUrl: text("registry_url").primaryKey(),
  /** Everything that the registry changed before this is here. */
  upTo: moment("up_to").notNull(),
  /** When the whole list was read, and what is no longer in it removed. */
  wholeAt: moment("whole_at").notNull(),
})
