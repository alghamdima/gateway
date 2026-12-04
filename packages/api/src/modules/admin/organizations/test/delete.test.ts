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

// An organization that still has credit can be deleted (ADR 0020): the database closes its ledger
// in the same transaction, with one closure entry that takes the balance to zero, so the entries,
// which are never deleted, sum to zero and the daily reconciliation reports nothing. Only a request
// in flight (a held amount or an open hold) stops a deletion. Real Postgres; skips without
// DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

// the auth server brings the email templates with it, which this suite does not build
vi.mock("@workspace/auth/server", () => ({
  auth: {},
  isPersonalOrganization: () => Promise.resolve(false),
}));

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

const SAR = 1_000_000;

describe.skipIf(!adminUrl)("deleting an organization closes its ledger", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let mutations: typeof import("../mutations");
  let ledger: typeof import("../../../credits/ledger");
  let lots: typeof import("../../../credits/lots");
  let invariants: typeof import("../../../reconciliation/invariants");
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_del_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    return id;
  };
  /** A top-up and what was spent of it, as real entries with their lot. */
  const fund = async (id: string, topUp: number, spent = 0) => {
    await ledger.applyEntry({
      organizationId: id,
      amount: topUp,
      kind: "top_up",
      idempotencyKey: `pay_${id}`,
    });
    if (spent) {
      await ledger.applyEntry({
        organizationId: id,
        amount: -spent,
        kind: "adjustment",
        idempotencyKey: `spent_${id}`,
      });
    }
  };
  /** A request in flight: its hold, and the account's held amount with it. */
  const hold = async (id: string, amount = 1500) => {
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${id}`}, ${id}, ${amount}, now() + interval '5 minutes', 3750000, 0, 3750000)`;
    await sql`update credit_account set held = ${amount} where organization_id = ${id}`;
  };
  const exists = async (id: string) =>
    (await sql`select 1 from organization where id = ${id}`).length === 1;
  const entries = (id: string) =>
    sql<
      { kind: string; amount: string; key: string; metadata: unknown }[]
    >`select kind::text as kind, amount::text as amount, idempotency_key as key, metadata
        from credit_ledger_entry where organization_id = ${id} order by created_at, id`;
  const closures = async (id: string) =>
    (await entries(id)).filter((entry) => entry.kind === "closure");
  const sum = async (id: string) =>
    (await entries(id)).reduce(
      (total, entry) => total + Number(entry.amount),
      0,
    );
  const lotsLeft = async (id: string) => {
    const { db } = await import("@workspace/db/server");
    const { remaining } = await lots.getLotRemainders(db, id);
    return [...remaining.values()].reduce((a, b) => a + b, 0);
  };
  const findings = async () =>
    invariants.hasLedgerFindings(await invariants.checkLedgerInvariants());
  /** The ways an organization is deleted: by staff, and by anything else through the cascade. */
  const ways = [
    ["staff", (id: string) => mutations.deleteOrganization({ id })],
    [
      "the cascade",
      (id: string) => sql`delete from organization where id = ${id}`,
    ],
  ] as const;

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    mutations = await import("../mutations");
    ledger = await import("../../../credits/ledger");
    lots = await import("../../../credits/lots");
    invariants = await import("../../../reconciliation/invariants");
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

  it.each(ways)(
    "by %s with credit left: one closure entry forfeits exactly what was left",
    async (_, remove) => {
      const id = await createOrganization();
      await fund(id, 10 * SAR, 2.5 * SAR);

      await remove(id);

      expect(await exists(id)).toBe(false);
      expect(await closures(id)).toEqual([
        {
          kind: "closure",
          amount: "-7500000",
          key: `closure:${id}`,
          metadata: { reason: "account_deleted", balanceMicroSar: 7_500_000 },
        },
      ]);
      expect(await sum(id)).toBe(0);
      expect(await lotsLeft(id)).toBe(0);
      expect(await findings()).toBe(false);
    },
  );

  it.each(ways)(
    "by %s with a debt: one closure entry writes off exactly what was owed",
    async (_, remove) => {
      const id = await createOrganization();
      await fund(id, 2 * SAR, 2 * SAR + 1);

      await remove(id);

      expect(await exists(id)).toBe(false);
      expect(await closures(id)).toMatchObject([
        { amount: "1", key: `closure:${id}` },
      ]);
      expect(await sum(id)).toBe(0);
      expect(await lotsLeft(id)).toBe(0);
      expect(await findings()).toBe(false);
    },
  );

  it.each(ways)(
    "by %s at zero, or with no account: nothing is written",
    async (_, remove) => {
      const zero = await createOrganization();
      await fund(zero, 5 * SAR, 5 * SAR);
      const never = await createOrganization();

      await remove(zero);
      await remove(never);

      expect(await exists(zero)).toBe(false);
      expect(await exists(never)).toBe(false);
      expect(await entries(zero)).toHaveLength(2);
      expect(await entries(never)).toHaveLength(0);
      expect(await findings()).toBe(false);
    },
  );

  it("by staff with a request in flight: refused with 409, and nothing is written", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    await hold(id);

    await expect(mutations.deleteOrganization({ id })).rejects.toMatchObject({
      status: 409,
      message:
        "A request of this organization is still running. Try again shortly.",
    });

    // refused by the database, before the gateway has forgotten anything
    expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    expect(await exists(id)).toBe(true);
    expect(await entries(id)).toHaveLength(1);
    expect(
      await sql`select balance::text, held::text from credit_account where organization_id = ${id}`,
    ).toEqual([{ balance: "5000000", held: "1500" }]);
  });

  it("by staff when the gateway cannot be reached: the deletion is taken back, and a retry is clean", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    removeOrganizationFromGateway.mockRejectedValueOnce(new Error("down"));

    await expect(mutations.deleteOrganization({ id })).rejects.toThrow("down");
    expect(await exists(id)).toBe(true);
    expect(await closures(id)).toHaveLength(0);

    await mutations.deleteOrganization({ id });
    expect(await exists(id)).toBe(false);
    expect(await closures(id)).toMatchObject([{ amount: "-5000000" }]);
  });

  it("by staff, a request cannot start once the deletion has: no hold opens while the gateway is told", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    let held: Promise<{ count: number }> | undefined;
    removeOrganizationFromGateway.mockImplementationOnce(async () => {
      // what the gateway's hold does to the account, tried while the deletion is under way
      held = sql`update credit_account set held = 1500 where organization_id = ${id}`;
      held.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    await mutations.deleteOrganization({ id });

    expect((await held)?.count).toBe(0);
    expect(await exists(id)).toBe(false);
    expect(await closures(id)).toMatchObject([{ amount: "-5000000" }]);
  });

  it("closes the ledger itself, not the cached balance", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    await sql`update credit_account set balance = ${SAR} where organization_id = ${id}`;

    await mutations.deleteOrganization({ id });

    expect(await closures(id)).toMatchObject([{ amount: "-5000000" }]);
    expect(await sum(id)).toBe(0);
  });

  it("by the cascade with a request in flight: the database refuses, whoever asks", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    await hold(id);

    await expect(
      sql`delete from organization where id = ${id}`,
    ).rejects.toMatchObject({ code: "23001" });
    // a held amount alone, as after a hold's row is gone, is still a request in flight
    await sql`update credit_reservation set settled_at = now() where organization_id = ${id}`;
    await expect(
      sql`delete from organization where id = ${id}`,
    ).rejects.toMatchObject({ code: "23001" });

    expect(await exists(id)).toBe(true);
    expect(await entries(id)).toHaveLength(1);
  });

  it("closes with credit that arrives while it is being deleted", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);
    let deletion: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await tx`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key)
        values (${`late_${id}`}, ${id}, ${3 * SAR}, 'top_up', ${`late_${id}`})`;
      await tx`update credit_account set balance = balance + ${3 * SAR} where organization_id = ${id}`;
      deletion = mutations.deleteOrganization({ id });
      // long enough for the deletion to have read the account, were it not waiting for this credit
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await deletion;

    expect(await closures(id)).toMatchObject([{ amount: "-8000000" }]);
    expect(await sum(id)).toBe(0);
  });

  it("writes one closure per organization: a second one fails, loudly", async () => {
    const id = await createOrganization();
    await fund(id, 5 * SAR);

    await sql`delete from credit_account where organization_id = ${id}`;
    expect(await closures(id)).toMatchObject([{ amount: "-5000000" }]);

    // an account made again for the same organization, with credit: it cannot be closed twice
    await sql`insert into credit_account (organization_id, balance) values (${id}, ${3 * SAR})`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key)
      values (${`again_${id}`}, ${id}, ${3 * SAR}, 'adjustment', ${`again_${id}`})`;
    await expect(
      sql`delete from credit_account where organization_id = ${id}`,
    ).rejects.toMatchObject({ code: "23505" });
    expect(await closures(id)).toHaveLength(1);

    // left consistent for the tests that read the invariants: the credit is taken out again
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key)
      values (${`out_${id}`}, ${id}, ${-3 * SAR}, 'adjustment', ${`out_${id}`})`;
    await sql`update credit_account set balance = 0 where organization_id = ${id}`;
  });

  it("leaves every sum by kind as it was: a closure is not a refund, a purchase or revenue", async () => {
    const byKind = async (id: string) =>
      Object.fromEntries(
        (
          await sql<{ kind: string; total: string }[]>`
            select kind::text as kind, sum(amount)::text as total
              from credit_ledger_entry where organization_id = ${id} group by kind`
        ).map((row) => [row.kind, Number(row.total)]),
      );
    const id = await createOrganization();
    await fund(id, 10 * SAR, 2.5 * SAR);
    const bought = () =>
      sql`select bought_micro_sar::text as bought from credit_account where organization_id = ${id}`;
    expect(await byKind(id)).toEqual({
      top_up: 10 * SAR,
      adjustment: -2.5 * SAR,
    });
    expect(await bought()).toEqual([{ bought: "10000000" }]);

    await mutations.deleteOrganization({ id });

    expect(await byKind(id)).toEqual({
      top_up: 10 * SAR,
      adjustment: -2.5 * SAR,
      closure: -7.5 * SAR,
    });
  });
});
