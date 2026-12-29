import { makeAnew, ownServerDatabaseUrl } from "./test-database.ts"

/** An empty database: what a server does depends on whether it has accounts. */
export default () => makeAnew(ownServerDatabaseUrl)
