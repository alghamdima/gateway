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

// A customer may delete an organization, or their account, with credit left (ADR 0020): the
// database closes the ledger with one closure entry, so the entries sum to zero. Only a request in
// flight stops them, with a 409 and before the gateway forgets the account. Real Postgres; skips
// without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

// what the deletion reads of an organization before it deletes it, and hands to the removal
const resourcesOf = (id: string) => ({
  virtualKeyIds: [`vk_${id}`],
  teamIds: [],
  customerIds: [],
});
const removeOrganizationFromGateway =
  vi.fn<(resources: ReturnType<typeof resourcesOf>) => Promise<void>>();
vi.mock("@workspace/gateway-client/server", () => ({
  gatewayResourcesOf: async (id: string) => resourcesOf(id),
  removeOrganizationFromGateway,
}));

describe.skipIf(!adminUrl)("a customer deletes what has credit left", () => {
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
  /** An account with a ledger behind it: one entry of its balance. */
  const account = async (organizationId: string, balance: number) => {
    await sql`insert into credit_account (organization_id, balance) values (${organizationId}, ${balance})`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key)
      values (${`e_${organizationId}`}, ${organizationId}, ${balance}, 'adjustment', ${`e_${organizationId}`})`;
  };
  /** A request in flight: its hold, and the account's held amount with it. */
  const hold = async (organizationId: string) => {
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${organizationId}`}, ${organizationId}, 1500, now() + interval '5 minutes', 3750000, 0, 3750000)`;
    await sql`update credit_account set held = 1500 where organization_id = ${organizationId}`;
  };
  const entries = (organizationId: string) =>
    sql<{ kind: string; amount: string; key: string }[]>`
      select kind::text as kind, amount::text as amount, idempotency_key as key
        from credit_ledger_entry where organization_id = ${organizationId} order by created_at, id`;
  const gone = async (organizationId: string) =>
    (await sql`select 1 from organization where id = ${organizationId}`)
      .length === 0;
  /** The owner's deletion: the hook deletes, and Better Auth's own delete then finds nothing. */
  const deleteOrganization = (id: string) =>
    hooks.organization.beforeDeleteOrganization({
      organization: { id },
    } as never);
  /** A user's deletion, by themselves or by staff: the preparation, then the user's row and its hook. */
  const deleteUser = async (id: string) => {
    await prepareAccountDeletion(id);
    await hooks.user.delete.before({ id } as never);
    await sql`delete from "user" where id = ${id}`;
  };
  const refusal = {
    statusCode: 409,
    body: {
      message:
        "A request is still running, so this cannot be deleted yet. Try again shortly.",
    },
  };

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

  it.each([
    ["credit left", 12_500_000, "-12500000"],
    ["a debt", -1, "1"],
  ] as const)(
    "lets an organization go with %s, and its ledger closes at zero",
    async (_, balance, closure) => {
      const id = await createOrganization();
      await account(id, balance);

      await deleteOrganization(id);

      expect(removeOrganizationFromGateway).toHaveBeenCalledWith(
        resourcesOf(id),
      );
      expect(await gone(id)).toBe(true);
      expect(await entries(id)).toEqual([
        { kind: "adjustment", amount: String(balance), key: `e_${id}` },
        { kind: "closure", amount: closure, key: `closure:${id}` },
      ]);
    },
  );

  it("refuses an organization with a request in flight, and writes nothing", async () => {
    const id = await createOrganization();
    await account(id, 12_500_000);
    await hold(id);

    await expect(deleteOrganization(id)).rejects.toMatchObject(refusal);

    expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    expect(await gone(id)).toBe(false);
    expect(await entries(id)).toHaveLength(1);
  });

  it("takes the deletion back when the gateway cannot be reached, so a retry is clean", async () => {
    const id = await createOrganization();
    await account(id, 12_500_000);
    removeOrganizationFromGateway.mockRejectedValueOnce(new Error("down"));

    await expect(deleteOrganization(id)).rejects.toThrow("down");
    expect(await gone(id)).toBe(false);
    expect(await entries(id)).toHaveLength(1);

    await deleteOrganization(id);
    expect(await gone(id)).toBe(true);
    expect(await entries(id)).toHaveLength(2);
  });

  it("writes nothing for an organization at zero, or with no account", async () => {
    const zero = await createOrganization();
    await sql`insert into credit_account (organization_id) values (${zero})`;
    const never = await createOrganization();

    await deleteOrganization(zero);
    await deleteOrganization(never);

    expect(await gone(zero)).toBe(true);
    expect(await gone(never)).toBe(true);
    expect(await entries(zero)).toHaveLength(0);
    expect(await entries(never)).toHaveLength(0);
  });

  it.each([
    ["credit left", 12_500_000, "-12500000"],
    ["a debt", -1, "1"],
  ] as const)(
    "lets an account go with %s in its personal account, whose ledger closes at zero",
    async (_, balance, closure) => {
      const user = await createUser();
      await account(user.organizationId, balance);

      await deleteUser(user.id);

      expect(await gone(user.organizationId)).toBe(true);
      expect(await entries(user.organizationId)).toEqual([
        {
          kind: "adjustment",
          amount: String(balance),
          key: `e_${user.organizationId}`,
        },
        {
          kind: "closure",
          amount: closure,
          key: `closure:${user.organizationId}`,
        },
      ]);
    },
  );

  it("refuses an account whose personal account has a request in flight, and writes nothing", async () => {
    const user = await createUser();
    await account(user.organizationId, 12_500_000);
    await hold(user.organizationId);

    await expect(deleteUser(user.id)).rejects.toMatchObject(refusal);

    expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    expect(await sql`select 1 from "user" where id = ${user.id}`).toHaveLength(
      1,
    );
    expect(await gone(user.organizationId)).toBe(false);
    expect(await entries(user.organizationId)).toHaveLength(1);
  });

  it("writes nothing for an account whose personal account is at zero", async () => {
    const user = await createUser();
    await sql`insert into credit_account (organization_id) values (${user.organizationId})`;

    await deleteUser(user.id);

    expect(await gone(user.organizationId)).toBe(true);
    expect(await entries(user.organizationId)).toHaveLength(0);
  });
});
