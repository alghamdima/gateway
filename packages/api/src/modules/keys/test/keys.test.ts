import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { roles } from "@workspace/auth";

import { fakeGateway } from "./fake-gateway";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Needs real Postgres: the unique keys, the foreign keys and the race on the
// gateway customer are the database's. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

describe.skipIf(!adminUrl)("organization API keys", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let keys: typeof import("../keys");
  let gateway: ReturnType<typeof fakeGateway>;
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_keys_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    return id;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    keys = await import("../keys");
  });

  beforeEach(() => {
    gateway = fakeGateway();
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("creates the gateway customer and the Default workspace's team once, then keys under the team, returned once and stored as a hash", async () => {
    const org = await createOrganization();
    const first = await keys.createKey(
      { organizationId: org, userId: "user_1", name: "prod" },
      gateway.client,
    );
    const second = await keys.createKey(
      { organizationId: org, userId: "user_1", name: "staging" },
      gateway.client,
    );

    expect(gateway.state.customers.size).toBe(1);
    const [mapping] =
      await sql`select customer_id from gateway_customer where organization_id = ${org}`;
    // both keys are in the Default workspace, under its team, which belongs to the customer (SPEC B2)
    const [workspace] =
      await sql`select id, gateway_team_id from workspace where organization_id = ${org} and is_default`;
    expect([...gateway.state.keys.values()].map((k) => k.teamId)).toEqual([
      workspace?.gateway_team_id,
      workspace?.gateway_team_id,
    ]);
    expect(gateway.state.teams.get(workspace?.gateway_team_id)).toBe(
      mapping?.customer_id,
    );
    const stored =
      await sql`select workspace_id, gateway_team_id from api_key where organization_id = ${org}`;
    expect(stored).toEqual([
      {
        workspace_id: workspace?.id,
        gateway_team_id: workspace?.gateway_team_id,
      },
      {
        workspace_id: workspace?.id,
        gateway_team_id: workspace?.gateway_team_id,
      },
    ]);

    expect(first.key).toMatch(/^sk-bf-/);
    expect(first.apiKey).toMatchObject({
      name: "prod",
      prefix: first.key.slice(0, 12),
    });
    expect(first.apiKey).not.toHaveProperty("valueHash");
    expect(first.apiKey).not.toHaveProperty("virtualKeyId");

    const rows =
      await sql`select * from api_key where organization_id = ${org}`;
    expect(rows).toHaveLength(2);
    // the key itself is nowhere in the table
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain(first.key);
      expect(JSON.stringify(row)).not.toContain(second.key);
    }
    expect(rows.find((r) => r.name === "prod")?.value_hash).toBe(
      keys.hashKey(first.key),
    );
  });

  it("records the spending limit, and gives the gateway only the expiry", async () => {
    const org = await createOrganization();
    const expiresAt = new Date(Date.now() + 86_400_000);
    const { apiKey } = await keys.createKey(
      {
        organizationId: org,
        userId: "user_1",
        name: "capped",
        limit: { limitMicroSar: 5_000_000, reset: "weekly" },
        expiresAt,
      },
      gateway.client,
    );
    const [sent] = [...gateway.state.keys.values()];
    // the limit is enforced by the credits plugin from this record (ADR 0013)
    expect(sent).toMatchObject({ expiresAt });
    expect(sent).not.toHaveProperty("limit");
    expect(apiKey).toMatchObject({
      limitMicroSar: 5_000_000,
      limitReset: "weekly",
    });
  });

  it("lets two organizations, and one organization twice, use the same key name", async () => {
    const first = await createOrganization();
    const second = await createOrganization();
    const made = await Promise.all([
      keys.createKey(
        { organizationId: first, userId: "u", name: "Production" },
        gateway.client,
      ),
      keys.createKey(
        { organizationId: second, userId: "u", name: "Production" },
        gateway.client,
      ),
    ]);
    const again = await keys.createKey(
      { organizationId: first, userId: "u", name: "Production" },
      gateway.client,
    );
    expect([...made, again].map((k) => k.apiKey.name)).toEqual([
      "Production",
      "Production",
      "Production",
    ]);
    // the gateway was given our ids, never the customer's name
    const sent = [...gateway.state.keys.values()].map((k) => k.name);
    expect(sent).not.toContain("Production");
    expect(sent).toEqual(
      expect.arrayContaining([
        made[0].apiKey.id,
        made[1].apiKey.id,
        again.apiKey.id,
      ]),
    );
  });

  it("renames only in the record", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: org, userId: "u", name: "old" },
      gateway.client,
    );
    const updated = await keys.updateKey(
      org,
      apiKey.id,
      { name: "new" },
      gateway.client,
    );
    expect(updated?.name).toBe("new");
    expect(gateway.state.updates).toEqual([]);
  });

  it("changes only the record when only the limit changes", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: org, userId: "u", name: "a" },
      gateway.client,
    );
    const updated = await keys.updateKey(
      org,
      apiKey.id,
      { limit: { limitMicroSar: 2_000_000, reset: "daily" } },
      gateway.client,
    );
    expect(gateway.state.updates).toEqual([]);
    expect(updated).toMatchObject({
      limitMicroSar: 2_000_000,
      limitReset: "daily",
    });
  });

  it("deletes the virtual key when recording it fails, and stores nothing", async () => {
    const org = await createOrganization();
    gateway.state.fixedValue = "sk-bf-duplicate-value-0000000000000000";
    await keys.createKey(
      { organizationId: org, userId: "u", name: "a" },
      gateway.client,
    );
    const before = await sql`select count(*)::int as n from api_key`;

    // same value -> same hash -> the insert fails on the unique hash
    await expect(
      keys.createKey(
        { organizationId: org, userId: "u", name: "b" },
        gateway.client,
      ),
    ).rejects.toMatchObject({
      cause: { constraint_name: "api_key_valueHash_unique" },
    });

    expect(gateway.state.keys.size).toBe(1);
    expect(gateway.state.deletedKeys).toHaveLength(1);
    expect(await sql`select count(*)::int as n from api_key`).toEqual(before);
  });

  it("stores nothing when the gateway refuses the key", async () => {
    const org = await createOrganization();
    gateway.state.failCreateKey = true;
    await expect(
      keys.createKey(
        { organizationId: org, userId: "u", name: "a" },
        gateway.client,
      ),
    ).rejects.toThrow(/gateway down/);
    expect(
      await sql`select * from api_key where organization_id = ${org}`,
    ).toHaveLength(0);
  });

  it("keeps one gateway customer and one team when first keys race, deleting the losers'", async () => {
    const org = await createOrganization();
    // all three have asked the gateway for a customer before any of them records one
    gateway.state.customerBarrier = 3;
    await Promise.all([
      keys.createKey(
        { organizationId: org, userId: "u", name: "a" },
        gateway.client,
      ),
      keys.createKey(
        { organizationId: org, userId: "u", name: "b" },
        gateway.client,
      ),
      keys.createKey(
        { organizationId: org, userId: "u", name: "c" },
        gateway.client,
      ),
    ]);
    const mappings =
      await sql`select customer_id from gateway_customer where organization_id = ${org}`;
    expect(mappings).toHaveLength(1);
    expect(gateway.state.deletedCustomers).toHaveLength(2);
    expect(gateway.state.customers).toEqual(
      new Set([mappings[0]?.customer_id]),
    );
    // every key sits under the team that won, which belongs to the customer that won
    const [workspace] =
      await sql`select gateway_team_id from workspace where organization_id = ${org} and is_default`;
    for (const key of gateway.state.keys.values()) {
      expect(key.teamId).toBe(workspace?.gateway_team_id);
    }
    expect(gateway.state.teams.get(workspace?.gateway_team_id)).toBe(
      mappings[0]?.customer_id,
    );
  });

  it("disables and renames in the gateway, and removes the limit in the record", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      {
        organizationId: org,
        userId: "u",
        name: "a",
        limit: { limitMicroSar: 1_000_000, reset: null },
      },
      gateway.client,
    );
    const updated = await keys.updateKey(
      org,
      apiKey.id,
      { disabled: true, name: "renamed", limit: null },
      gateway.client,
    );
    expect(gateway.state.updates).toEqual([
      [expect.any(String), { isActive: false }],
    ]);
    expect(updated).toMatchObject({
      name: "renamed",
      limitMicroSar: null,
      limitReset: null,
    });
    expect(updated?.disabledAt).toBeInstanceOf(Date);

    const enabled = await keys.updateKey(
      org,
      apiKey.id,
      { disabled: false },
      gateway.client,
    );
    expect(enabled?.disabledAt).toBeNull();
  });

  it("will not touch another organization's key", async () => {
    const owner = await createOrganization();
    const other = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: owner, userId: "u", name: "a" },
      gateway.client,
    );
    expect(
      await keys.updateKey(
        other,
        apiKey.id,
        { disabled: true },
        gateway.client,
      ),
    ).toBeUndefined();
    expect(await keys.deleteKey(other, apiKey.id, gateway.client)).toBe(false);
    expect(gateway.state.updates).toEqual([]);
    expect(gateway.state.deletedKeys).toEqual([]);
    expect(await keys.listKeys(other)).toEqual([]);
  });

  it("deletes the virtual key before the record", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: org, userId: "u", name: "a" },
      gateway.client,
    );
    expect(await keys.deleteKey(org, apiKey.id, gateway.client)).toBe(true);
    expect(gateway.state.keys.size).toBe(0);
    expect(await keys.listKeys(org)).toEqual([]);
  });

  it("keeps the record when the gateway cannot delete the key", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: org, userId: "u", name: "a" },
      gateway.client,
    );
    gateway.client.deleteVirtualKey = async () => {
      throw new Error("gateway down");
    };
    await expect(
      keys.deleteKey(org, apiKey.id, gateway.client),
    ).rejects.toThrow(/gateway down/);
    expect(await keys.listKeys(org)).toHaveLength(1);
  });
});

// SPEC B2, ORG-02: every role may manage keys (the API narrows a member to their own);
// billing and managing workspaces are the owner's and admins'
describe("what each organization role may do", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["member", false],
  ] as const)("%s", (role, isManager) => {
    for (const action of ["create", "read", "update", "delete"] as const) {
      expect(roles[role].authorize({ apiKey: [action] }).success).toBe(true);
    }
    expect(roles[role].authorize({ workspace: ["read"] }).success).toBe(true);
    expect(roles[role].authorize({ workspace: ["create"] }).success).toBe(
      isManager,
    );
    expect(roles[role].authorize({ billing: ["read"] }).success).toBe(
      isManager,
    );
  });
});
