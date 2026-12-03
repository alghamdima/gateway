import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Staff cannot delete an organization that still holds money: its credit account would cascade
// away while its ledger entries stay, and the daily reconciliation would report it for ever.
// Real Postgres; skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

// the auth server brings the email templates with it, which this suite does not build
vi.mock("@workspace/auth/server", () => ({
  auth: {},
  isPersonalOrganization: () => Promise.resolve(false),
}));

describe.skipIf(!adminUrl)("staff delete an organization", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let mutations: typeof import("../mutations");
  let seq = 0;

  const createOrganization = async (balance: number, held = 0) => {
    const id = `org_del_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`insert into credit_account (organization_id, balance, held) values (${id}, ${balance}, ${held})`;
    return id;
  };
  const exists = async (id: string) =>
    (await sql`select 1 from organization where id = ${id}`).length === 1;
  const refusal = { status: 409, message: expect.stringContaining("zero") };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    mutations = await import("../mutations");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("is refused while the organization has a balance, in credit or in debt", async () => {
    for (const balance of [10_000_000, 1, -1]) {
      const id = await createOrganization(balance);
      await expect(mutations.deleteOrganization({ id })).rejects.toMatchObject(
        refusal,
      );
      expect(await exists(id)).toBe(true);
    }
  });

  it("is refused while an amount is held or a hold is open", async () => {
    const held = await createOrganization(0, 1500);
    await expect(
      mutations.deleteOrganization({ id: held }),
    ).rejects.toMatchObject(refusal);

    const open = await createOrganization(0);
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${open}`}, ${open}, 1500, now() + interval '5 minutes', 3750000, 0, 3750000)`;
    await expect(
      mutations.deleteOrganization({ id: open }),
    ).rejects.toMatchObject(refusal);
    expect(await exists(open)).toBe(true);
  });

  it("is refused when credit arrives while it is being deleted", async () => {
    const id = await createOrganization(0);
    let deletion: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await tx`update credit_account set balance = 5000000 where organization_id = ${id}`;
      deletion = mutations.deleteOrganization({ id });
      deletion.catch(() => undefined);
      // long enough for the deletion to have read the account, were it not waiting for this credit
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await expect(deletion).rejects.toMatchObject(refusal);
    expect(await exists(id)).toBe(true);
  });

  it("is allowed at zero, and for an organization that never had an account", async () => {
    const zero = await createOrganization(0);
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, settled_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${zero}`}, ${zero}, 1500, now(), now(), 3750000, 0, 3750000)`;
    await mutations.deleteOrganization({ id: zero });
    expect(await exists(zero)).toBe(false);

    const id = `org_del_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await mutations.deleteOrganization({ id });
    expect(await exists(id)).toBe(false);
  });
});
