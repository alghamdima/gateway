import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type { Server } from "node:http";
import type postgres from "postgres";

// The one way an organization is deleted, with nothing mocked: the real removal, the real gateway
// client, and a fake gateway that is a local HTTP server recording what it is asked to delete.
// The database delete goes first, in the transaction, and the gateway is then told exactly what
// the organization had, which was read before the delete. Real Postgres; skips without
// DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

describe.skipIf(!adminUrl)("deleteOrganizationEverywhere", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let deleteOrganizationEverywhere: typeof import("../credit").deleteOrganizationEverywhere;
  let gateway: Server;
  const deleted = { calls: [] as string[], fail: false };

  /** An organization with a key, a second workspace with its team, and a gateway customer. */
  const createOrganization = async (id: string) => {
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`update workspace set gateway_team_id = ${`team_${id}`} where organization_id = ${id} and is_default`;
    await sql`insert into gateway_customer (organization_id, customer_id) values (${id}, ${`cust_${id}`})`;
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values (${`user_${id}`}, ${id}, ${`${id}@example.com`}, true, now(), now())`;
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, workspace_id)
      values (${`key_${id}`}, ${id}, ${`user_${id}`}, 'k', ${`vk_${id}`}, 'sk-bf-test', ${`hash_${id}`},
              (select id from workspace where organization_id = ${id} and is_default))`;
  };
  const rowsOf = async (id: string) => {
    const [row] = await sql<{ organizations: number; keys: number }[]>`
      select (select count(*)::int from organization where id = ${id}) as organizations,
             (select count(*)::int from api_key where organization_id = ${id}) as keys`;
    return row;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 2 });
    // the fake gateway: every DELETE is recorded as "<kind>:<id>"; a customer's fails on demand
    gateway = createServer((request, response) => {
      const [, kind = "", id = ""] =
        /^\/api\/governance\/([a-z-]+)\/(.+)$/.exec(request.url ?? "") ?? [];
      if (request.method !== "DELETE" || !kind) {
        response.writeHead(404).end();
        return;
      }
      if (kind === "customers" && deleted.fail) {
        response.writeHead(500).end("the gateway is down");
        return;
      }
      deleted.calls.push(`${kind}:${id}`);
      response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
    await new Promise<void>((resolve) => {
      gateway.listen(0, "127.0.0.1", resolve);
    });
    const address = gateway.address();
    // this machine's .env.local may name a real gateway: the suite never reaches it. Set here,
    // not passed in by turbo, so no test of this package gets the real values by default
    Object.assign(process.env, {
      GATEWAY_URL: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
      GATEWAY_ADMIN_USERNAME: "fake",
      GATEWAY_ADMIN_PASSWORD: "fake",
    });
    ({ deleteOrganizationEverywhere } = await import("../credit"));
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
    gateway.close();
  });

  it("deletes the rows, then removes from the gateway the key, the team and the customer it read before", async () => {
    await createOrganization("org_a");
    await createOrganization("org_other");
    deleted.calls = [];

    await deleteOrganizationEverywhere("org_a");

    expect(deleted.calls).toEqual([
      "virtual-keys:vk_org_a",
      "teams:team_org_a",
      "customers:cust_org_a",
    ]);
    expect(await rowsOf("org_a")).toEqual({ organizations: 0, keys: 0 });
    expect(await rowsOf("org_other")).toEqual({ organizations: 1, keys: 1 });
  });

  it("takes the delete back when the gateway fails, and a retry removes everything", async () => {
    await createOrganization("org_b");
    deleted.calls = [];
    deleted.fail = true;

    await expect(deleteOrganizationEverywhere("org_b")).rejects.toThrow(
      "answered 500",
    );
    expect(await rowsOf("org_b")).toEqual({ organizations: 1, keys: 1 });

    deleted.fail = false;
    deleted.calls = [];
    await deleteOrganizationEverywhere("org_b");
    expect(deleted.calls).toEqual([
      "virtual-keys:vk_org_b",
      "teams:team_org_b",
      "customers:cust_org_b",
    ]);
    expect(await rowsOf("org_b")).toEqual({ organizations: 0, keys: 0 });
  });

  it("calls no gateway for an organization that has nothing there", async () => {
    await sql`insert into organization (id, name, slug, created_at) values ('org_c', 'org_c', 'org_c', now())`;
    deleted.calls = [];

    await deleteOrganizationEverywhere("org_c");

    expect(deleted.calls).toEqual([]);
    expect(await rowsOf("org_c")).toEqual({ organizations: 0, keys: 0 });
  });
});
