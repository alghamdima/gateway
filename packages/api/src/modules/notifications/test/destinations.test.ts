import { createHmac } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Transport } from "../outbound";
import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Slack and webhook destinations (docs/platform/plans/notifications.md, stage 4): who may add one, what
// address is refused, that nothing returns or stores the address in the clear, that an alert reaches a
// destination once and signed, and that one that keeps failing is switched off. Real Postgres, no
// network: the transport is replaced. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

vi.mock("@workspace/email/server", () => ({
  sendEmail: async () => undefined,
}));

const SAR = 1_000_000;
const ORIGIN = "https://app.example.com";
const SLACK = "https://hooks.slack.com/services/T000/B000/SLACKSECRETPART";
const HOOK = "https://alerts.customer.example/in/HOOKSECRETPART";

describe.skipIf(!adminUrl)("notification destinations", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let destinations: typeof import("../destinations");
  let spend: typeof import("../spend-alerts");
  let seq = 0;

  /** What the fake network was asked to send, and what it answers. */
  const posts: {
    host: string;
    path: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  let answer = 200;
  const transport: Transport = {
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    post: async ({ url, body, headers }) => {
      posts.push({ host: url.hostname, path: url.pathname, body, headers });
      return answer;
    },
  };

  const createOrganization = async (plan = "business") => {
    const id = `org_nd_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${`Org ${seq}`}, ${id}, now())`;
    await sql`update account_plan set plan_id = ${plan} where organization_id = ${id}`;
    for (const role of ["owner", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${role}@${id}.example`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    const [workspace] = await sql<{ id: string }[]>`
      select id from workspace where organization_id = ${id} and is_default`;
    return { id, owner: `${id}_owner`, workspaceId: workspace?.id ?? "" };
  };

  /** A workspace budget of SAR 100 a month with `spent` already charged. */
  const budgetSpent = async (
    org: { id: string; workspaceId: string },
    spent: number,
  ) => {
    await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${org.workspaceId}, 'monthly', ${100 * SAR})
              on conflict do nothing`;
    const id = `ch_nd_${++seq}`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, workspace_id,
                                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${id}, ${org.id}, ${-spent * SAR}, 'usage', ${id}, ${org.workspaceId}, ${Math.round((spent * SAR) / 3.75)}, 3750000, 0, 3750000)`;
  };

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= "x".repeat(40);
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    destinations = await import("../destinations");
    spend = await import("../spend-alerts");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  beforeEach(() => {
    posts.length = 0;
    answer = 200;
  });

  it("lets an owner on a plan with it add a destination, and never returns or stores its address in the clear", async () => {
    const org = await createOrganization();
    const slack = await destinations.createDestination(org.id, org.owner, {
      kind: "slack",
      name: "#alerts",
      url: SLACK,
      alerts: ["workspace_budget"],
    });
    expect(slack.signingSecret).toBeNull();
    expect(slack.destination).toMatchObject({
      kind: "slack",
      hint: "hooks.slack.com",
      alerts: ["workspace_budget"],
    });
    const hook = await destinations.createDestination(org.id, org.owner, {
      kind: "webhook",
      name: "ops",
      url: HOOK,
      alerts: ["workspace_budget", "price_drop"],
    });
    expect(hook.signingSecret).toMatch(/^whsec_/);

    const listed = JSON.stringify(
      await destinations.listDestinations(org.id, org.owner),
    );
    const stored = JSON.stringify(
      await sql`select * from notification_destination where organization_id = ${org.id}`,
    );
    for (const secret of [
      "SLACKSECRETPART",
      "HOOKSECRETPART",
      hook.signingSecret ?? "-",
    ]) {
      expect(listed).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }
    expect(JSON.stringify([slack, hook.destination])).not.toContain(
      "SECRETPART",
    );
  });

  it("refuses a member, a plan without it, and every address that is not a public https one", async () => {
    const org = await createOrganization();
    const standard = await createOrganization("standard");
    const input = {
      kind: "webhook" as const,
      name: "x",
      url: HOOK,
      alerts: [],
    };
    await expect(
      destinations.createDestination(org.id, `${org.id}_member`, input),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      destinations.createDestination(standard.id, standard.owner, input),
    ).rejects.toMatchObject({
      status: 403,
      code: "organization:plans.error.notInPlan.advancedNotifications",
    });
    for (const [url, reason] of [
      ["http://alerts.customer.example/in", "not_https"],
      ["https://user:pw@alerts.customer.example/in", "has_credentials"],
      ["https://127.0.0.1/in", "not_public"],
      ["https://169.254.169.254/latest", "not_public"],
      ["https://[::1]/in", "not_public"],
    ]) {
      await expect(
        destinations.createDestination(org.id, org.owner, {
          ...input,
          url: url ?? "",
        }),
      ).rejects.toMatchObject({
        status: 422,
        code: `organization:notifications.destinations.error.${reason}`,
      });
    }
    // a Slack destination is Slack's own address
    await expect(
      destinations.createDestination(org.id, org.owner, {
        ...input,
        kind: "slack",
        url: HOOK,
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "organization:notifications.destinations.error.not_slack",
    });
    // another account's destination is not there to change or test
    const other = await createOrganization();
    const theirs = await destinations.createDestination(
      other.id,
      other.owner,
      input,
    );
    await expect(
      destinations.updateDestination(org.id, org.owner, theirs.destination.id, {
        name: "mine",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      destinations.testDestination(
        org.id,
        org.owner,
        theirs.destination.id,
        transport,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("sends a budget alert to Slack as text and to a webhook signed, once", async () => {
    const org = await createOrganization();
    await destinations.createDestination(org.id, org.owner, {
      kind: "slack",
      name: "#alerts",
      url: SLACK,
      alerts: ["workspace_budget"],
    });
    const hook = await destinations.createDestination(org.id, org.owner, {
      kind: "webhook",
      name: "ops",
      url: HOOK,
      alerts: ["workspace_budget"],
    });
    // one that takes other alerts only
    await destinations.createDestination(org.id, org.owner, {
      kind: "webhook",
      name: "models",
      url: HOOK,
      alerts: ["price_drop"],
    });
    await budgetSpent(org, 85);

    await spend.checkSpendAlerts({ origin: ORIGIN, transport });
    expect(posts.map((post) => post.host).sort()).toEqual([
      "alerts.customer.example",
      "hooks.slack.com",
    ]);
    const toSlack = posts.find((post) => post.host === "hooks.slack.com");
    expect(JSON.parse(toSlack?.body ?? "{}")).toEqual({
      text: expect.stringContaining(
        "The workspace Default has reached 80% of its monthly limit",
      ),
    });
    const toHook = posts.find(
      (post) => post.host === "alerts.customer.example",
    );
    const payload = JSON.parse(toHook?.body ?? "{}") as Record<string, unknown>;
    expect(payload).toMatchObject({
      type: "workspace_budget",
      organization: { id: org.id },
      data: {
        kind: "workspace",
        share_percent: 80,
        limit_micro_sar: 100 * SAR,
        spent_micro_sar: 85 * SAR,
        window: "monthly",
      },
    });
    // the signature is the HMAC of "<t>.<body>" with the secret shown once
    const [, t, v1] =
      /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
        toHook?.headers["x-lemru-signature"] ?? "",
      ) ?? [];
    expect(v1).toBe(
      createHmac("sha256", hook.signingSecret ?? "")
        .update(`${t}.${toHook?.body}`)
        .digest("hex"),
    );

    posts.length = 0;
    await spend.checkSpendAlerts({ origin: ORIGIN, transport });
    expect(posts).toEqual([]);
  });

  it("switches a destination off after the staff's number of failed sends in a row, says why, and works again once enabled", async () => {
    const org = await createOrganization();
    const { destination } = await destinations.createDestination(
      org.id,
      org.owner,
      {
        kind: "webhook",
        name: "down",
        url: HOOK,
        alerts: ["workspace_budget"],
      },
    );
    await sql`update notification_defaults set destination_max_failures = 2`;
    const message = {
      type: "workspace_budget" as const,
      text: "t",
      organization: { id: org.id, name: "Org" },
      data: {},
    };
    const deliver = (eventKey: string) =>
      destinations.deliverToDestinations({
        organizationId: org.id,
        alert: "workspace_budget",
        eventKeys: [eventKey],
        message,
        transport,
      });
    const state = async () =>
      (await destinations.listDestinations(org.id, org.owner)).find(
        (item) => item.id === destination.id,
      );

    answer = 500;
    expect(await deliver("e1")).toBe(0);
    expect(await state()).toMatchObject({
      consecutiveFailures: 1,
      disabledAt: null,
    });
    // a success in between starts the count again
    answer = 200;
    expect(await deliver("e2")).toBe(1);
    expect(await state()).toMatchObject({ consecutiveFailures: 0 });
    answer = 500;
    await deliver("e3");
    await deliver("e4");
    expect(await state()).toMatchObject({
      consecutiveFailures: 2,
      disabledReason: "It answered 500.",
    });
    expect((await state())?.disabledAt).not.toBeNull();
    // switched off: nothing is sent to it
    posts.length = 0;
    answer = 200;
    expect(await deliver("e5")).toBe(0);
    expect(posts).toEqual([]);

    await destinations.updateDestination(org.id, org.owner, destination.id, {
      isEnabled: true,
    });
    expect(await state()).toMatchObject({
      consecutiveFailures: 0,
      disabledAt: null,
      disabledReason: null,
    });
    expect(await deliver("e6")).toBe(1);
    await sql`update notification_defaults set destination_max_failures = 5`;
  });

  it("sends a test that says whether it landed, without counting a failure", async () => {
    const org = await createOrganization();
    const { destination } = await destinations.createDestination(
      org.id,
      org.owner,
      { kind: "slack", name: "#alerts", url: SLACK, alerts: [] },
    );
    expect(
      await destinations.testDestination(
        org.id,
        org.owner,
        destination.id,
        transport,
      ),
    ).toEqual({ isDelivered: true, detail: "" });
    expect(JSON.parse(posts[0]?.body ?? "{}")).toEqual({
      text: expect.stringContaining("test alert"),
    });
    answer = 404;
    expect(
      await destinations.testDestination(
        org.id,
        org.owner,
        destination.id,
        transport,
      ),
    ).toEqual({
      isDelivered: false,
      detail: "It answered 404.",
    });
    expect(
      (await destinations.listDestinations(org.id, org.owner))[0],
    ).toMatchObject({ consecutiveFailures: 0 });
  });

  it("stops sending when the account's plan no longer has it or the alert is off", async () => {
    const org = await createOrganization();
    await destinations.createDestination(org.id, org.owner, {
      kind: "webhook",
      name: "ops",
      url: HOOK,
      alerts: ["workspace_budget"],
    });
    await budgetSpent(org, 85);
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${org.id}`;
    await spend.checkSpendAlerts({ origin: ORIGIN, transport });
    expect(posts).toEqual([]);
  });

  it("never says a lower share after a higher one, even when spend falls back as holds settle", async () => {
    const org = await createOrganization();
    await destinations.createDestination(org.id, org.owner, {
      kind: "webhook",
      name: "ops",
      url: HOOK,
      alerts: ["workspace_budget"],
    });
    // 95 charged and 6 in flight: 101%
    await budgetSpent(org, 95);
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, workspace_id,
                                               usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`hold_${org.id}`}, ${org.id}, ${6 * SAR}, now() + interval '5 minutes', ${org.workspaceId}, 3750000, 0, 3750000)`;
    await spend.checkSpendAlerts({ origin: ORIGIN, transport });
    expect(
      posts.map(
        (post) =>
          (JSON.parse(post.body) as { data: { share_percent: number } }).data
            .share_percent,
      ),
    ).toEqual([100]);
    posts.length = 0;
    // the request settles for nothing: back to 95%
    await sql`update credit_reservation set settled_at = now() where id = ${`hold_${org.id}`}`;
    await spend.checkSpendAlerts({ origin: ORIGIN, transport });
    expect(posts).toEqual([]);
  });

  it("does not put a fault of ours on the customer's destination, and sends once it is fixed", async () => {
    const org = await createOrganization();
    const { destination } = await destinations.createDestination(
      org.id,
      org.owner,
      { kind: "webhook", name: "ops", url: HOOK, alerts: ["workspace_budget"] },
    );
    const [row] = await sql<
      { url_encrypted: string }[]
    >`select url_encrypted from notification_destination where id = ${destination.id}`;
    await sql`update notification_destination set url_encrypted = 'v1.broken.broken.broken' where id = ${destination.id}`;
    const message = {
      type: "workspace_budget" as const,
      text: "t",
      organization: { id: org.id, name: "Org" },
      data: {},
    };
    const deliver = () =>
      destinations.deliverToDestinations({
        organizationId: org.id,
        alert: "workspace_budget",
        eventKeys: ["e-ours"],
        message,
        transport,
      });
    for (let i = 0; i < 6; i++) expect(await deliver()).toBe(0);
    expect(
      (await destinations.listDestinations(org.id, org.owner))[0],
    ).toMatchObject({ consecutiveFailures: 0, disabledAt: null });
    await sql`update notification_destination set url_encrypted = ${row?.url_encrypted ?? ""} where id = ${destination.id}`;
    expect(await deliver()).toBe(1);
  });
});
