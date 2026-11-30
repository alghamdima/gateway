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

// The spend alerts (docs/platform/plans/notifications.md, stage 3): a workspace's budget, a member's
// budget or a key's limit reaching a share of itself, told once per share and window to the right
// people. Real Postgres. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const sent = vi.hoisted(
  () =>
    [] as {
      to: string;
      template: string;
      variables: Record<string, unknown>;
    }[],
);
vi.mock("@workspace/email/server", () => ({
  sendEmail: async (email: (typeof sent)[number]) => {
    sent.push(email);
  },
}));

const SAR = 1_000_000;
const ORIGIN = "https://app.example.com";

describe.skipIf(!adminUrl)("the spend alerts", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let alerts: typeof import("../spend-alerts");
  let settings: typeof import("../settings");
  let seq = 0;

  /** An account with an owner, an admin and a plain member, on the given plan, and its Default workspace. */
  const createOrganization = async (plan = "business") => {
    const id = `org_sa_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${`Org ${seq}`}, ${id}, now())`;
    await sql`update account_plan set plan_id = ${plan} where organization_id = ${id}`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${role}@${id}.example`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    const [workspace] = await sql<{ id: string }[]>`
      select id from workspace where organization_id = ${id} and is_default`;
    return { id, workspaceId: workspace?.id ?? "" };
  };

  /** A key of the account's member in its Default workspace, with a limit of its own or none. */
  const key = async (
    org: { id: string; workspaceId: string },
    limit: number | null,
    reset: string | null = null,
  ) => {
    const id = `vk_sa_${++seq}`;
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, limit_micro_sar, limit_reset, workspace_id)
      values (${id}, ${org.id}, ${`${org.id}_member`}, ${`key ${seq}`}, ${id}, 'sk-test', ${id}, ${limit}, ${reset}, ${org.workspaceId})`;
    return id;
  };

  /** A charge through a key, as the credits plugin writes it. */
  const charge = async (
    org: { id: string; workspaceId: string },
    keyId: string,
    amount: number,
    daysAgo = 0,
  ) => {
    const id = `ch_sa_${++seq}`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id,
                                                 created_at, cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${id}, ${org.id}, ${-amount}, 'usage', ${id}, ${keyId}, ${org.workspaceId}, ${`${org.id}_member`},
              now() - make_interval(days => ${daysAgo}), ${Math.round(amount / 3.75)}, 3750000, 0, 3750000)`;
  };

  const run = () => alerts.checkSpendAlerts({ origin: ORIGIN });
  const mail = (orgId: string) =>
    sent
      .filter((email) => email.to.endsWith(`@${orgId}.example`))
      .map(
        (email) =>
          `${email.to.split("@")[0]}:${String(email.variables.kind)}:${String(email.variables.share)}`,
      )
      .sort();

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    alerts = await import("../spend-alerts");
    settings = await import("../settings");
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

  it("tells the owner and admins when a workspace reaches 80% and then 100% of its budget, once each, counting holds", async () => {
    const org = await createOrganization();
    const k = await key(org, null);
    await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${org.workspaceId}, 'monthly', ${100 * SAR})`;
    await charge(org, k, 70 * SAR);
    await run();
    expect(mail(org.id)).toEqual([]);

    // a request in flight counts, as it does when the plugin takes a hold
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, virtual_key_id, workspace_id,
                                               usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`hold_${org.id}`}, ${org.id}, ${12 * SAR}, now() + interval '5 minutes', ${k}, ${org.workspaceId}, 3750000, 0, 3750000)`;
    await run();
    expect(mail(org.id)).toEqual(["admin:workspace:80", "owner:workspace:80"]);
    expect(sent[0]?.variables).toMatchObject({
      url: `${ORIGIN}/dashboard/${org.id}/workspaces/${org.workspaceId}`,
      subject: "Default",
      spent: expect.stringMatching(/^SAR\s82\.00$/),
      limit: expect.stringMatching(/^SAR\s100\.00$/),
      window: "monthly",
    });

    sent.length = 0;
    await run();
    expect(mail(org.id)).toEqual([]); // still at 82%: not again

    await charge(org, k, 20 * SAR);
    await run();
    expect(mail(org.id)).toEqual([
      "admin:workspace:100",
      "owner:workspace:100",
    ]);
    sent.length = 0;
    await run();
    expect(mail(org.id)).toEqual([]);
  });

  it("says only the highest share when several are crossed at once, and none of them again", async () => {
    const org = await createOrganization();
    const k = await key(org, null);
    await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${org.workspaceId}, 'daily', ${10 * SAR})`;
    await charge(org, k, 11 * SAR);
    await run();
    expect(mail(org.id)).toEqual([
      "admin:workspace:100",
      "owner:workspace:100",
    ]);
    sent.length = 0;
    await run();
    expect(mail(org.id)).toEqual([]);
  });

  it("tells the member too about their own budget and their key's limit, and leaves old windows out", async () => {
    const org = await createOrganization();
    const limited = await key(org, 50 * SAR, "monthly");
    await sql`insert into member_budget (organization_id, user_id, "window", limit_micro_sar) values (${org.id}, ${`${org.id}_member`}, 'daily', ${40 * SAR})`;
    // last year's spend is in no current window
    await charge(org, limited, 500 * SAR, 400);
    await run();
    expect(mail(org.id)).toEqual([]);

    await charge(org, limited, 45 * SAR);
    await run();
    expect(mail(org.id)).toEqual([
      "admin:key:80",
      "admin:member:100",
      "member:key:80",
      "member:member:100",
      "owner:key:80",
      "owner:member:100",
    ]);
  });

  it("counts a key's lifetime limit from the start", async () => {
    const org = await createOrganization();
    const lifetime = await key(org, 100 * SAR, null);
    await charge(org, lifetime, 85 * SAR, 400);
    await run();
    expect(mail(org.id)).toEqual([
      "admin:key:80",
      "member:key:80",
      "owner:key:80",
    ]);
    expect(sent[0]?.variables.window).toBe("lifetime");
  });

  it("uses the account's own shares, stays silent when off or below the plan, and never tells a member who left", async () => {
    const own = await createOrganization();
    const off = await createOrganization();
    const standard = await createOrganization("standard");
    for (const org of [own, off, standard]) {
      const k = await key(org, null);
      await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${org.workspaceId}, 'monthly', ${100 * SAR})`;
      await charge(org, k, 55 * SAR);
    }
    await settings.setAlert(own.id, `${own.id}_owner`, "workspace_budget", {
      isEnabled: true,
      toAdmins: true,
      recipientUserIds: [`${own.id}_member`],
      sharesPercent: [90, 50, 50],
    });
    await settings.setAlert(off.id, `${off.id}_owner`, "workspace_budget", {
      isEnabled: false,
      toAdmins: true,
      recipientUserIds: [],
      sharesPercent: [50],
    });
    await sql`delete from member where user_id = ${`${own.id}_admin`}`;
    await run();
    expect(mail(own.id)).toEqual(["member:workspace:50", "owner:workspace:50"]);
    expect(mail(off.id)).toEqual([]);
    expect(mail(standard.id)).toEqual([]);
    const page = await settings.getNotificationSettings(
      own.id,
      `${own.id}_owner`,
    );
    expect(
      page.alerts.find((item) => item.alert === "workspace_budget"),
    ).toMatchObject({
      sharesPercent: [50, 90],
      hasShares: true,
      isAllowed: true,
    });
    expect(page.defaultSharesPercent).toEqual([80, 100]);
  });

  it("alerts again at the new shares when a limit is raised in the same window", async () => {
    const org = await createOrganization();
    const k = await key(org, null);
    await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${org.workspaceId}, 'monthly', ${100 * SAR})`;
    await charge(org, k, 85 * SAR);
    await run();
    expect(mail(org.id)).toEqual(["admin:workspace:80", "owner:workspace:80"]);
    sent.length = 0;
    await sql`update workspace_budget set limit_micro_sar = ${1000 * SAR} where workspace_id = ${org.workspaceId}`;
    await charge(org, k, 720 * SAR); // 805 of 1,000
    await run();
    expect(mail(org.id)).toEqual(["admin:workspace:80", "owner:workspace:80"]);
  });
});
