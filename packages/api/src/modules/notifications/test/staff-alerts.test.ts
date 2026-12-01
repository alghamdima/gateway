import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type { TestDatabase } from "@workspace/db/testing";
import type { GatewayProviderKeyLimits } from "@workspace/gateway-client/server";
import type postgres from "postgres";

// Alerts for staff about our accounts with the providers (stage 5): a limit nearly used up, a provider
// refusing our account; told once, and again only after it has been over. Real Postgres, a fake gateway.
// Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const sent = vi.hoisted(
  () =>
    [] as {
      to: string;
      template: string;
      variables: { url: string; lines: string[] };
    }[],
);
vi.mock("@workspace/email/server", () => ({
  sendEmail: async (email: (typeof sent)[number]) => {
    sent.push(email);
  },
}));

const ORIGIN = "https://app.example.com";

/** One key of ours at a provider, with `remaining` of 5,000 requests left and the refusals given. */
const key = (
  remaining: number,
  refusals: GatewayProviderKeyLimits["refusals"] = [],
): GatewayProviderKeyLimits => ({
  provider: "openai",
  keyId: "key_1",
  keyName: "main",
  models: [
    {
      model: "gpt-x",
      observedAt: "2026-11-30T10:00:00Z",
      reportsLimits: true,
      limits: [
        {
          name: "requests",
          limit: 5000,
          remaining,
          resetsAt: null,
          resetRaw: "",
          lowestRemaining: remaining,
          lowestLimit: 5000,
          lowestAt: null,
        },
        // a limit the provider did not give a figure for is not judged
        {
          name: "tokens",
          limit: null,
          remaining: null,
          resetsAt: null,
          resetRaw: "",
          lowestRemaining: null,
          lowestLimit: null,
          lowestAt: null,
        },
      ],
    },
  ],
  refusals,
});

describe.skipIf(!adminUrl)("alerts for staff", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let alerts: typeof import("../staff-alerts");

  const run = (keys: GatewayProviderKeyLimits[], now = new Date()) =>
    alerts.checkProviderAlerts({
      origin: ORIGIN,
      now,
      gateway: fakeGatewayClient({
        listProviderLimits: async () => ({ windowMinutes: 60, keys }),
      }),
    });

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    alerts = await import("../staff-alerts");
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

  it("tells the staff named once when a limit of ours is at or under the staff's share, and again only after it recovered", async () => {
    await sql`update notification_defaults set staff_alert_emails = array['ops@example.com', 'lead@example.com']`;
    expect(await run([key(4000)])).toEqual({
      active: 0,
      fresh: 0,
      over: 0,
      emailed: 0,
    });

    // 500 of 5,000 is the staff's 10%
    expect(await run([key(500)])).toEqual({
      active: 1,
      fresh: 1,
      over: 0,
      emailed: 2,
    });
    expect(sent.map((email) => email.to).sort()).toEqual([
      "lead@example.com",
      "ops@example.com",
    ]);
    expect(sent[0]).toMatchObject({
      template: "provider-alert",
      variables: {
        url: `${ORIGIN}/admin/providers`,
        lines: [
          "openai, key main: requests for gpt-x at 10% left (500 of 5,000)",
        ],
      },
    });

    sent.length = 0;
    expect(await run([key(100)])).toMatchObject({
      active: 1,
      fresh: 0,
      emailed: 0,
    }); // still low: not again
    // recovered for a moment: not forgotten, so a dip a minute later tells no one
    expect(await run([key(4500)])).toMatchObject({ active: 0, over: 0 });
    expect(await run([key(300)])).toMatchObject({ fresh: 0, emailed: 0 });
    // gone for the gateway's whole window (an hour): forgotten, and told again when it comes back
    const later = new Date(Date.now() + 61 * 60_000);
    expect(await run([key(4500)], later)).toMatchObject({
      active: 0,
      over: 1,
      emailed: 0,
    });
    expect(await run([key(200)], later)).toMatchObject({
      fresh: 1,
      emailed: 2,
    });
  });

  it("tells about a provider refusing our account, but not about its everyday rate limit", async () => {
    await sql`delete from staff_alert_state`;
    await sql`update notification_defaults set staff_alert_emails = array['ops@example.com']`;
    const result = await run([
      key(4000, [
        { class: "rate_limit", inWindow: 40, lastAt: null },
        { class: "quota", inWindow: 3, lastAt: null },
        { class: "credential", inWindow: 0, lastAt: null },
      ]),
    ]);
    expect(result).toEqual({ active: 1, fresh: 1, over: 0, emailed: 1 });
    expect(sent[0]?.variables.lines).toEqual([
      "openai, key main: its balance or spend cap is used up (3 refused in the last hour)",
    ]);
  });

  it("uses the staff's own share, and with no one named remembers nothing, so it is told once someone is", async () => {
    await sql`delete from staff_alert_state`;
    await sql`update notification_defaults set staff_alert_emails = '{}', provider_limit_alert_percent = 50`;
    expect(await run([key(2400)])).toEqual({
      active: 1,
      fresh: 0,
      over: 0,
      emailed: 0,
    });
    expect(sent).toEqual([]);
    await sql`update notification_defaults set staff_alert_emails = array['ops@example.com']`;
    expect(await run([key(2400)])).toEqual({
      active: 1,
      fresh: 1,
      over: 0,
      emailed: 1,
    });
    await sql`update notification_defaults set provider_limit_alert_percent = 10`;
  });

  it("tells once when two runs meet the same condition at the same moment", async () => {
    await sql`delete from staff_alert_state`;
    await sql`update notification_defaults set staff_alert_emails = array['ops@example.com']`;
    await Promise.all([run([key(10)]), run([key(10)]), run([key(10)])]);
    expect(sent).toHaveLength(1);
  });

  it("tells about a provider and model answering without usage, which the gateway counted", async () => {
    await sql`delete from staff_alert_state`;
    await sql`update notification_defaults set staff_alert_emails = array['ops@example.com']`;
    await sql`insert into organization (id, name, slug, created_at) values ('org_uc', 'uc', 'uc', now()) on conflict do nothing`;
    const charge = async (id: string, counted: boolean, minutesAgo: number) => {
      const metadata = counted
        ? { provider: "acme", model: "m-1", usage_counted_by_gateway: true }
        : { provider: "acme", model: "m-1" };
      await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, metadata, created_at,
                                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values (${id}, 'org_uc', -100, 'usage', ${id}, ${sql.json(metadata)}, now() - make_interval(mins => ${minutesAgo}),
                27, 3750000, 0, 3750000)`;
    };
    await charge("uc_1", true, 5);
    await charge("uc_2", true, 10);
    await charge("uc_3", false, 5); // reported its own usage: not told
    await charge("uc_4", true, 120); // outside the gateway's window
    const result = await run([key(4000)]);
    expect(result).toMatchObject({ active: 1, fresh: 1, emailed: 1 });
    expect(sent[0]?.variables.lines).toEqual([
      "acme, m-1: 2 answers in the last hour came without usage; the gateway counted their tokens and charged by its count",
    ]);
    // still happening: not told again
    sent.length = 0;
    expect(await run([key(4000)])).toMatchObject({ fresh: 0, emailed: 0 });
  });
});
