import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// A customer cannot delete an organization, or an account whose personal account, still holds
// money: the credit account would cascade away under its ledger entries, the credit would be lost
// and the daily reconciliation would report it for ever. Real Postgres; skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const removeOrganizationFromGateway = vi.fn<(id: string) => Promise<void>>();
vi.mock("@workspace/gateway-client/server", () => ({
  removeOrganizationFromGateway,
}));

describe.skipIf(!adminUrl)("a customer deletes what holds money", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let hooks: typeof import("..").hooks;
  let prepareAccountDeletion: typeof import("../user/delete").prepareAccountDeletion;
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    return id;
  };
  /** A user and their personal account. */
  const createUser = async () => {
    const id = `user_${++seq}`;
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values (${id}, ${id}, ${`${id}@example.com`}, true, now(), now())`;
    const organizationId = await createOrganization();
    await sql`insert into personal_account (user_id, organization_id) values (${id}, ${organizationId})`;
    return { id, organizationId };
  };
  const account = (organizationId: string, balance: number, held = 0) =>
    sql`insert into credit_account (organization_id, balance, held) values (${organizationId}, ${balance}, ${held})`;
  const hold = (organizationId: string, settled: boolean) =>
    sql`insert into credit_reservation (id, organization_id, amount, expires_at, settled_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${organizationId}`}, ${organizationId}, 1500, now() + interval '5 minutes', ${settled ? sql`now()` : null}, 3750000, 0, 3750000)`;
  const deleteOrganization = (id: string) =>
    hooks.organization.beforeDeleteOrganization({
      organization: { id },
    } as never);

  /** Each way an account holds money: a balance, a debt, a held amount, an open hold. */
  const holdsMoney = [
    ["a balance", (id: string) => account(id, 12_500_000), "SAR\u00a012.50"],
    ["a debt", (id: string) => account(id, -1), "-SAR\u00a00.000001"],
    ["a held amount", (id: string) => account(id, 0, 1500), "SAR\u00a00.00"],
    ["an open hold", (id: string) => hold(id, false), "SAR\u00a00.00"],
  ] as const;

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 2 });
    ({ hooks } = await import(".."));
    ({ prepareAccountDeletion } = await import("../user/delete"));
  });

  beforeEach(() => {
    removeOrganizationFromGateway.mockClear();
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it.each(holdsMoney)(
    "refuses an organization with %s, before the gateway forgets it",
    async (_, give, amount) => {
      const id = await createOrganization();
      await give(id);

      await expect(deleteOrganization(id)).rejects.toMatchObject({
        statusCode: 409,
        body: { message: expect.stringContaining(amount) },
      });
      expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    },
  );

  it("tells the owner how much is left and what can be done with it", async () => {
    const id = await createOrganization();
    await account(id, 12_500_000);

    await expect(deleteOrganization(id)).rejects.toMatchObject({
      statusCode: 409,
      body: {
        message:
          "This organization still has SAR\u00a012.50 of credit, so it cannot be deleted yet. Spend it, or refund a recent top-up on the Credits page while its refund is still offered.",
      },
    });
  });

  it("lets an organization go at zero, with or without an account", async () => {
    const zero = await createOrganization();
    await account(zero, 0);
    await hold(zero, true);
    await expect(deleteOrganization(zero)).resolves.toBeUndefined();
    expect(removeOrganizationFromGateway).toHaveBeenCalledWith(zero);

    const never = await createOrganization();
    await expect(deleteOrganization(never)).resolves.toBeUndefined();
    expect(removeOrganizationFromGateway).toHaveBeenCalledWith(never);
  });

  it.each(holdsMoney)(
    "refuses an account whose personal account has %s",
    async (_, give, amount) => {
      const user = await createUser();
      await give(user.organizationId);

      await expect(prepareAccountDeletion(user.id)).rejects.toMatchObject({
        statusCode: 409,
        body: { message: expect.stringContaining(amount) },
      });
      await expect(
        hooks.user.delete.before({ id: user.id } as never),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    },
  );

  it("lets an account go at zero, and its personal account with it", async () => {
    const user = await createUser();
    await account(user.organizationId, 0);
    const deleted = { id: user.id } as never;

    await hooks.user.delete.before(deleted);
    expect(removeOrganizationFromGateway).toHaveBeenCalledWith(
      user.organizationId,
    );
    await sql`delete from "user" where id = ${user.id}`;
    await hooks.user.delete.after(deleted);

    for (const table of ["organization", "credit_account"] as const) {
      const column = table === "organization" ? "id" : "organization_id";
      expect(
        await sql`select 1 from ${sql(table)} where ${sql(column)} = ${user.organizationId}`,
      ).toHaveLength(0);
    }
  });
});
