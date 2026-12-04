import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { env } from "./env";
import * as schema from "./schema";

const client = postgres(env.DATABASE_URL, { idle_timeout: 20 });
export const db = drizzle({ client, schema, casing: "snake_case" });

/**
 * A few connections of their own, for a transaction that does nothing but
 * hold an advisory lock while the work it guards runs through `db`. Taken from
 * `db`'s pool, enough such transactions at once would hold every connection
 * and leave the work none to run on. Here a holder only ever waits for `db`,
 * and nothing that holds a connection of `db` may wait for one of these.
 */
const lockClient = postgres(env.DATABASE_URL, { max: 4, idle_timeout: 20 });
export const lockDb = drizzle({ client: lockClient, casing: "snake_case" });
