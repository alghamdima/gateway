import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

export interface TestDatabase {
  /** Connection string of the throwaway database. */
  url: string;
  /** Drops the database. Close every connection to it first. */
  drop: () => Promise<void>;
}

/**
 * Creates an empty database next to the one in `adminUrl`, applies every
 * migration to it, and returns its URL. For tests that need real Postgres
 * behaviour (constraints, roles, triggers, concurrency). The role in
 * `adminUrl` needs CREATEDB.
 */
export const createTestDatabase = async (
  adminUrl: string,
): Promise<TestDatabase> => {
  const name = `test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  await admin.unsafe(`CREATE DATABASE "${name}"`);

  const target = new URL(adminUrl);
  target.pathname = `/${name}`;
  const url = target.toString();

  const client = postgres(url, { max: 1, onnotice: () => undefined });
  await migrate(drizzle({ client, casing: "snake_case" }), {
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
  });
  await client.end();

  return {
    url,
    drop: async () => {
      await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      await admin.end();
    },
  };
};

/**
 * Removes every plan's rate limits in the database at `url` (the migrations
 * give each plan some, ADR 0022). For tests of something else that send
 * requests through the gateway faster than a customer's plan allows.
 */
export const liftPlanRateLimits = async (url: string) => {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await client`update plan set requests_per_second = null, requests_per_minute = null, tokens_per_minute = null`;
  } finally {
    await client.end();
  }
};

/**
 * Publishes a (provider, model) pair in the catalog of the database at `url`,
 * as staff do in the admin (docs/platform/plans/catalog-foundation.md): the
 * gateway serves, and `/api/v1/models` lists, published models only. For
 * tests that send requests through the gateway.
 */
export const publishCatalogModel = async (
  url: string,
  provider: string,
  model: string,
) => {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const id = `${provider}/${model}`;
    await client`
      with created as (
        insert into catalog_model (id, name, status) values (${id}, ${model}, 'published')
        on conflict (id) do update set status = 'published'
      )
      insert into catalog_model_endpoint (model_id, provider, provider_model)
      values (${id}, ${provider}, ${model})
      on conflict (provider, provider_model) do nothing`;
  } finally {
    await client.end();
  }
};
