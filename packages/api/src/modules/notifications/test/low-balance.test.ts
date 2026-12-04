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

// Needs real Postgres: the check reads accounts, ledger entries and members.
// Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const SAR = 1_000_000;

/** The staff alert settings, as migration 0078 starts them. */
const STAFF = {
  staffAlertEmails: [],
  reconciliationToleranceMicroUsd: 1,
  reconciliationToleranceRatioPpm: 100,
  providerLimitAlertPercent: 10,
};

/** Emails are recorded, not sent. */
const sent = vi.hoisted(
  () =>
    [] as {
      to: string;
      template: string;
      variables: Record<string, unknown>;
    }[],
);
vi.mock("@workspace/email/server", () => ({
  sendEmail: async (email: {
    to: string;
    template: string;
    variables: Record<string, unknown>;
  }) => {
    sent.push(email);
  },
}));

describe.skipIf(!adminUrl)("the low-balance alert", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let lowBalance: typeof import("../low-balance");
  let settings: typeof import("../settings");
  let defaults: typeof import("../defaults");
  let seq = 0;

  /** An organization with an owner, an admin and a plain member. */
  const createOrganization = async () => {
    const id = `org_low_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${`Org ${seq}`}, ${id}, now())`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${role}@${id}.example`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    return id;
  };

  const entry = async (
    organizationId: string,
    amount: number,
    kind = amount > 0 ? "top_up" : "usage",
  ) => {
    const id = `low_${++seq}`;
    const isUsage = kind === "usage";
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${id}, ${organizationId}, ${amount}, ${kind}, ${id}, ${isUsage ? Math.round(-amount / 3.75) : null}, ${isUsage ? 3_750_000 : null}, ${isUsage ? 0 : null}, ${isUsage ? 3_750_000 : null})`;
    await sql`insert into credit_account (organization_id, balance) values (${organizationId}, ${amount})
      on conflict (organization_id) do update set balance = credit_account.balance + ${amount}`;
  };

  const check = () =>
    lowBalance.checkLowBalances({ origin: "https://app.example.com" });
  const sentTo = (organizationId: string) =>
    sent
      .filter((email) => email.to.endsWith(`@${organizationId}.example`))
      .map((email) => email.to)
      .sort();

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    lowBalance = await import("../low-balance");
    settings = await import("../settings");
    defaults = await import("../defaults");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  beforeEach(() => {
    sent.length = 0;
  });

  const setAlert = (
    organizationId: string,
    input: {
      isEnabled?: boolean;
      thresholdMicroSar?: number | null;
      recipientUserId?: string | null;
    },
  ) =>
    settings.setLowBalanceAlert(organizationId, `${organizationId}_owner`, {
      isEnabled: true,
      thresholdMicroSar: null,
      recipientUserId: null,
      ...input,
    });

  it("emails the owner once per dip, and again only once the balance is back clearly above (OpenRouter)", async () => {
    const org = await createOrganization();
    await entry(org, 40 * SAR);
    await check();
    expect(sentTo(org)).toEqual([]);

    await entry(org, -24 * SAR); // SAR 16 left, under the SAR 20 default
    await check();
    expect(sentTo(org)).toEqual([`owner@${org}.example`]);
    expect(sent.find((e) => e.to === `owner@${org}.example`)).toMatchObject({
      template: "low-balance",
      variables: {
        url: `https://app.example.com/dashboard/${org}/credits`,
        available: expect.stringMatching(/^SAR\s16\.00$/),
        threshold: expect.stringMatching(/^SAR\s20\.00$/),
      },
    });

    sent.length = 0;
    await check();
    expect(sentTo(org)).toEqual([]); // still low: not again

    // back above the amount but within the staff's SAR 5 margin: hovering, no new alert
    await entry(org, 6 * SAR); // SAR 22
    await check();
    await entry(org, -4 * SAR); // SAR 18
    await check();
    expect(sentTo(org)).toEqual([]);

    // clearly above, then a new dip
    await entry(org, 10 * SAR); // SAR 28
    await check();
    await entry(org, -14 * SAR); // SAR 14
    await check();
    expect(sentTo(org)).toEqual([`owner@${org}.example`]);
  });

  it("goes to the one member chosen, and to the owner again once that member leaves", async () => {
    const org = await createOrganization();
    await entry(org, 40 * SAR);
    await setAlert(org, { recipientUserId: `${org}_member` });
    await entry(org, -30 * SAR);
    await check();
    expect(sentTo(org)).toEqual([`member@${org}.example`]);

    sent.length = 0;
    await sql`delete from member where user_id = ${`${org}_member`}`;
    // a new setting starts a new watch
    await setAlert(org, { thresholdMicroSar: 15 * SAR });
    await check();
    expect(sentTo(org)).toEqual([`owner@${org}.example`]);
  });

  it("refuses an address outside the account, and a member who is not an owner or admin", async () => {
    const org = await createOrganization();
    const other = await createOrganization();
    await expect(
      setAlert(org, { recipientUserId: `${other}_owner` }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      settings.setLowBalanceAlert(org, `${org}_member`, {
        isEnabled: false,
        thresholdMicroSar: null,
        recipientUserId: null,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("counts requests in flight against what is available", async () => {
    const org = await createOrganization();
    await entry(org, 24 * SAR);
    await sql`update credit_account set held = ${8 * SAR} where organization_id = ${org}`;
    await check();
    expect(sentTo(org)).toHaveLength(1);
  });

  it("leaves alone an account that never had credit, and one that turned the alert off", async () => {
    const fresh = await createOrganization();
    await sql`insert into credit_account (organization_id, balance) values (${fresh}, 0)`;
    const off = await createOrganization();
    await entry(off, 40 * SAR);
    await entry(off, -36 * SAR);
    await setAlert(off, { isEnabled: false });

    await check();
    expect(sentTo(fresh)).toEqual([]);
    expect(sentTo(off)).toEqual([]);
    expect(await lowBalance.lowBalanceStatus(fresh)).toMatchObject({
      isLow: false,
    });
    expect(await lowBalance.lowBalanceStatus(off)).toMatchObject({
      isLow: false,
    });
  });

  it("uses the account's own amount, the staff's default otherwise, and shows the banner while low", async () => {
    const org = await createOrganization();
    await entry(org, 30 * SAR);
    expect(await lowBalance.lowBalanceStatus(org)).toMatchObject({
      isLow: false,
    });
    await setAlert(org, { thresholdMicroSar: 50 * SAR });
    expect(await settings.lowBalanceAlertOf(org)).toMatchObject({
      thresholdMicroSar: 50 * SAR,
      effectiveThresholdMicroSar: 50 * SAR,
      recipientUserId: null,
      recipient: { email: `owner@${org}.example` },
    });
    expect(await lowBalance.lowBalanceStatus(org)).toEqual({
      isLow: true,
      availableMicroSar: 30 * SAR,
      thresholdMicroSar: 50 * SAR,
    });
    await check();
    expect(sentTo(org)).toHaveLength(1);

    // the staff's default moves every account that did not choose
    const fresh = await createOrganization();
    await entry(fresh, 30 * SAR);
    await defaults.updateNotificationDefaults({
      lowBalanceThresholdMicroSar: 40 * SAR,
      lowBalanceRearmMarginMicroSar: 5 * SAR,
      recentUseDays: 30,
      sharesPercent: [100, 80, 80],
      destinationMaxFailures: 5,
      ...STAFF,
      staffId: "staff_1",
    });
    expect(await defaults.getNotificationDefaults()).toMatchObject({
      lowBalanceThresholdMicroSar: 40 * SAR,
      sharesPercent: [80, 100],
    });
    const [change] = await defaults.getNotificationDefaultsChanges();
    expect(change).toMatchObject({
      changedBy: "staff_1",
      before: { lowBalanceThresholdMicroSar: 20 * SAR },
      after: { lowBalanceThresholdMicroSar: 40 * SAR },
    });
    await check();
    expect(sentTo(fresh)).toHaveLength(1);
    await defaults.updateNotificationDefaults({
      lowBalanceThresholdMicroSar: 20 * SAR,
      lowBalanceRearmMarginMicroSar: 5 * SAR,
      recentUseDays: 30,
      sharesPercent: [80, 100],
      destinationMaxFailures: 5,
      ...STAFF,
      staffId: "staff_1",
    });
  });

  it("sends one email when two runs meet the same dip at once", async () => {
    const org = await createOrganization();
    await entry(org, 40 * SAR);
    await entry(org, -30 * SAR);
    await Promise.all([check(), check(), check()]);
    expect(sentTo(org)).toHaveLength(1);
  });

  it("does not tell the same dip again when the setting is saved unchanged or switched off and on", async () => {
    const org = await createOrganization();
    await entry(org, 40 * SAR);
    await entry(org, -30 * SAR);
    await check();
    expect(sentTo(org)).toHaveLength(1);
    sent.length = 0;
    await setAlert(org, {});
    await setAlert(org, { isEnabled: false });
    await setAlert(org, { isEnabled: true });
    await check();
    expect(sentTo(org)).toEqual([]);
  });
});
