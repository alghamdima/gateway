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

// The model alerts (docs/platform/plans/notifications.md, stage 2): who is told about a model's
// retirement, a price drop or a new model, once, and who is not. Real Postgres. Skips without DATABASE_URL.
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

/** The data policy of one account leaves a model out; every other account is open. */
const restricted = vi.hoisted(() => ({ organizationId: "", offered: [""] }));
vi.mock("../../data-policy/policy", () => ({
  accessForOrganization: async (organizationId: string) =>
    organizationId === restricted.organizationId
      ? { allowAll: false, providers: [] }
      : { allowAll: true },
}));
vi.mock("../../v1/models", () => ({
  listPublicModels: async () => ({
    data: restricted.offered.map((id) => ({ id })),
  }),
}));

const ORIGIN = "https://app.example.com";

describe.skipIf(!adminUrl)("the model alerts", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let alerts: typeof import("../model-alerts");
  let seq = 0;

  /** An account with an owner, an admin and a plain member, on the given plan. */
  const createOrganization = async (plan = "standard") => {
    const id = `org_ma_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${`Org ${seq}`}, ${id}, now())`;
    await sql`update account_plan set plan_id = ${plan} where organization_id = ${id}`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${role}@${id}.example`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    return id;
  };

  /** A published catalog model served by openai under the same name. */
  const model = async (
    name: string,
    retiresOn: string | null = null,
    replacement: string | null = null,
  ) => {
    const id = `openai/${name}`;
    await sql`insert into catalog_model (id, name, status, retires_on, replacement_model_id)
      values (${id}, ${name.toUpperCase()}, 'published', ${retiresOn}, ${replacement})`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values (${id}, 'openai', ${name})`;
    return id;
  };

  /** Charged requests of an account on a model, `daysAgo` days back. */
  const use = async (
    organizationId: string,
    name: string,
    requests = 1,
    daysAgo = 1,
  ) => {
    for (let i = 0; i < requests; i++) {
      const id = `use_${++seq}`;
      await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, metadata, created_at,
                                                   cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values (${id}, ${organizationId}, -1000, 'usage', ${id}, ${sql.json({ provider: "openai", model: name })},
                now() - make_interval(days => ${daysAgo}), 267, 3750000, 0, 3750000)`;
    }
  };

  /** A provider-wide price version in force from `minutesAgo` minutes back. */
  const price = async (
    name: string,
    inputUsd: string,
    outputUsd: string,
    minutesAgo: number,
    keyId: string | null = null,
  ) => {
    await sql`insert into model_price (provider, model, provider_key_id, effective_from, input_usd, output_usd, source, created_by, created_at)
      values ('openai', ${name}, ${keyId}, now() - make_interval(mins => ${minutesAgo}), ${inputUsd}, ${outputUsd}, 'manual', 'staff_1',
              now() - make_interval(mins => ${minutesAgo}))`;
  };

  const sentTo = (organizationId: string, template?: string) =>
    sent
      .filter((email) => email.to.endsWith(`@${organizationId}.example`))
      .filter((email) => !template || email.template === template)
      .map((email) => email.to)
      .sort();

  const turnOn = async (
    organizationId: string,
    alert: string,
    isEnabled = true,
  ) =>
    sql`insert into notification_setting (organization_id, alert, is_enabled) values (${organizationId}, ${alert}, ${isEnabled})
        on conflict (organization_id, alert) do update set is_enabled = ${isEnabled}`;

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    alerts = await import("../model-alerts");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  beforeEach(() => {
    sent.length = 0;
    restricted.organizationId = "";
  });

  it("tells the owner and admins of accounts that used a retiring model recently, once per model and date", async () => {
    const next = await model("next-1");
    const old = await model("old-1", "2099-03-01", next);
    await model("gone-1", "2020-01-01"); // its day has passed: nothing to announce
    const user = await createOrganization();
    const stranger = await createOrganization();
    const stale = await createOrganization();
    const off = await createOrganization();
    await use(user, "old-1");
    await use(stranger, "next-1");
    await use(stale, "old-1", 1, 45); // outside the staff's 30 days of recent use
    await use(off, "old-1");
    await use(off, "gone-1");
    await turnOn(off, "model_deprecation", false);

    expect(
      await alerts.alertModelDeprecations({ origin: ORIGIN }),
    ).toMatchObject({ emailed: 2 });
    expect(sentTo(user)).toEqual([
      `admin@${user}.example`,
      `owner@${user}.example`,
    ]);
    expect(sentTo(stranger)).toEqual([]);
    expect(sentTo(stale)).toEqual([]);
    expect(sentTo(off)).toEqual([]);
    expect(sent[0]).toMatchObject({
      template: "model-deprecation",
      variables: {
        url: `${ORIGIN}/models/openai/old-1`,
        modelId: old,
        modelName: "OLD-1",
        retiresOn: "March 1, 2099",
        replacementId: next,
        replacementUrl: `${ORIGIN}/models/openai/next-1`,
      },
    });

    // again: no one twice
    sent.length = 0;
    await alerts.alertModelDeprecations({ origin: ORIGIN });
    expect(sent).toEqual([]);
    // a changed date is news
    await sql`update catalog_model set retires_on = '2099-06-01' where id = ${old}`;
    await alerts.alertModelDeprecations({ origin: ORIGIN });
    expect(sentTo(user)).toHaveLength(2);
  });

  it("names a member on top of the roles, and never one who left", async () => {
    await model("old-2", "2099-03-01");
    const org = await createOrganization();
    await use(org, "old-2");
    await sql`insert into notification_recipient (organization_id, alert, user_id) values
      (${org}, 'model_deprecation', ${`${org}_member`})`;
    await sql`delete from member where user_id = ${`${org}_admin`}`;
    await alerts.alertModelDeprecations({ origin: ORIGIN });
    expect(sentTo(org)).toEqual([
      `member@${org}.example`,
      `owner@${org}.example`,
    ]);
  });

  it("sends one digest of price drops on endpoints in recent use, busiest first, in the provider's USD", async () => {
    for (const name of ["busy", "quiet", "dearer", "unused", "keyed"])
      await model(name);
    const org = await createOrganization();
    const other = await createOrganization();
    await use(org, "quiet", 1);
    await use(org, "busy", 3);
    await use(org, "dearer", 2);
    await use(org, "keyed", 2);
    await use(other, "unused", 0);
    // the first run starts the watch: history before it is not announced
    await price("busy", "0.000003", "0.000010", 600);
    expect(
      await alerts.sendPriceDropDigests({
        origin: ORIGIN,
        now: new Date(Date.now() - 300 * 60_000),
      }),
    ).toEqual({ drops: 0, emailed: 0 });

    await price("busy", "0.000002", "0.000010", 60); // input down
    await price("quiet", "0.000005", "0.000020", 600);
    await price("quiet", "0.000005", "0.000015", 50); // output down
    await price("dearer", "0.000001", "0.000002", 600);
    await price("dearer", "0.000002", "0.000002", 40); // up: not a drop
    await price("unused", "0.000009", "0.000009", 600);
    await price("unused", "0.000001", "0.000001", 30); // no one here used it
    await price("keyed", "0.000004", "0.000004", 600);
    await price("keyed", "0.000001", "0.000001", 20, "key_1"); // a key's own price is not the provider's

    const result = await alerts.sendPriceDropDigests({ origin: ORIGIN });
    expect(result).toEqual({ drops: 3, emailed: 2 });
    expect(sentTo(org, "price-drops")).toEqual([
      `admin@${org}.example`,
      `owner@${org}.example`,
    ]);
    expect(sentTo(other)).toEqual([]);
    expect(sent[0]?.variables).toMatchObject({
      url: `${ORIGIN}/models`,
      drops: [
        {
          model: "openai/busy",
          provider: "openai",
          input: { before: "$3.00", after: "$2.00" },
          output: null,
        },
        {
          model: "openai/quiet",
          provider: "openai",
          input: null,
          output: { before: "$20.00", after: "$15.00" },
        },
      ],
      others: [],
    });

    // the next run has nothing new
    sent.length = 0;
    expect(await alerts.sendPriceDropDigests({ origin: ORIGIN })).toEqual({
      drops: 0,
      emailed: 0,
    });
    expect(sent).toEqual([]);
  });

  it("announces new models in one email to accounts that asked and whose plan has it, leaving out what a data policy excludes", async () => {
    const asked = await createOrganization("business");
    const notAsked = await createOrganization("business");
    const noPlan = await createOrganization("standard");
    const policy = await createOrganization("business");
    for (const org of [asked, noPlan, policy]) await turnOn(org, "new_model");
    // the first run starts the watch
    expect(
      await alerts.alertNewModels({
        origin: ORIGIN,
        now: new Date(Date.now() - 60_000),
      }),
    ).toEqual({ published: 0, emailed: 0 });

    for (const name of ["fresh-a", "fresh-b"]) {
      await sql`insert into catalog_model (id, name, status) values (${`openai/${name}`}, ${name}, 'published')`;
      await sql`insert into catalog_model_change (model_id, before, after, changed_by)
        values (${`openai/${name}`}, ${sql.json({ status: "draft" })}, ${sql.json({ status: "published" })}, 'staff_1')`;
    }
    // a rename of a published model is not a new model
    await sql`insert into catalog_model_change (model_id, before, after, changed_by)
      values ('openai/busy', ${sql.json({ status: "published", name: "a" })}, ${sql.json({ status: "published", name: "b" })}, 'staff_1')`;
    restricted.organizationId = policy;
    restricted.offered = ["openai/fresh-a"];

    const result = await alerts.alertNewModels({ origin: ORIGIN });
    expect(result).toEqual({ published: 2, emailed: 4 });
    expect(sentTo(asked)).toEqual([
      `admin@${asked}.example`,
      `owner@${asked}.example`,
    ]);
    expect(sentTo(notAsked)).toEqual([]);
    expect(sentTo(noPlan)).toEqual([]);
    const idsFor = (org: string) => {
      const email = sent.find((item) => item.to === `owner@${org}.example`);
      const models = (email?.variables.models ?? []) as { id: string }[];
      return new Set(models.map((item) => item.id));
    };
    expect(idsFor(asked)).toEqual(
      new Set(["openai/fresh-a", "openai/fresh-b"]),
    );
    expect(idsFor(policy)).toEqual(new Set(["openai/fresh-a"]));

    // the next run looks back over the same models and tells no one again
    sent.length = 0;
    expect(await alerts.alertNewModels({ origin: ORIGIN })).toEqual({
      published: 2,
      emailed: 0,
    });

    // a publication whose time is before the last run (a transaction that committed late) is still told
    await sql`insert into catalog_model (id, name, status) values ('openai/late', 'late', 'published')`;
    await sql`insert into catalog_model_change (model_id, before, after, changed_by, changed_at)
      values ('openai/late', ${sql.json({ status: "draft" })}, ${sql.json({ status: "published" })}, 'staff_1',
              now() - interval '2 minutes')`;
    restricted.organizationId = "";
    await alerts.alertNewModels({ origin: ORIGIN });
    expect(idsFor(asked)).toEqual(new Set(["openai/late"]));
  });

  it("puts in the digest a price approved to take effect just before the last run", async () => {
    await model("late-price");
    const org = await createOrganization();
    await use(org, "late-price", 2);
    await price("late-price", "0.000004", "0.000004", 600);
    await alerts.sendPriceDropDigests({ origin: ORIGIN });
    sent.length = 0;
    // effective a minute ago, written now: before the cursor the last run left
    await price("late-price", "0.000002", "0.000004", 1);
    await alerts.sendPriceDropDigests({ origin: ORIGIN });
    expect(sentTo(org, "price-drops")).toEqual([
      `admin@${org}.example`,
      `owner@${org}.example`,
    ]);
    sent.length = 0;
    await alerts.sendPriceDropDigests({ origin: ORIGIN });
    expect(sent).toEqual([]);
  });
});
