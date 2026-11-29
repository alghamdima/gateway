import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { changeCatalogAppSchema } from "../../../schema";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Apps on the model page (docs/platform/plans/model-page.md, stage 8): public
// only once staff approve them, under the name staff set. Real Postgres;
// skips without it.
const adminUrl = process.env.DATABASE_URL;
const HOUR_MS = 3_600_000;

describe.skipIf(!adminUrl)("apps that call a model", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let apps: typeof import("../apps");
  const now = new Date();
  const hourAgo = new Date(
    Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - HOUR_MS,
  );
  const since = new Date(now.getTime() - 30 * 24 * HOUR_MS);
  const endpoints = [{ provider: "openai", providerModel: "gpt-apps" }];

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 2 });
    apps = await import("../apps");

    await sql`insert into catalog_app (origin, suggested_title, display_name, status) values
      ('https://approved.example', 'Sent Title', 'Approved App', 'approved'),
      ('https://pending.example', 'Famous App', null, 'pending'),
      ('https://hidden.example', 'Hidden', 'Hidden App', 'hidden'),
      ('https://small.example', '', 'Small App', 'approved')`;
    await sql`insert into model_app_stat_hourly (hour, provider, model, origin, requests, tokens) values
      (${hourAgo}, 'openai', 'gpt-apps', 'https://approved.example', 3, 3000),
      (${hourAgo}, 'openai', 'gpt-apps', 'https://pending.example', 9, 90000),
      (${hourAgo}, 'openai', 'gpt-apps', 'https://hidden.example', 9, 90000),
      (${hourAgo}, 'openai', 'gpt-apps', 'https://small.example', 1, 10),
      (${hourAgo}, 'openai', 'other-model', 'https://small.example', 50, 50000)`;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("shows approved apps only, under staff's name, the most tokens on this model first", async () => {
    const shown = await apps.topAppsForModel({
      endpoints,
      since,
      now,
      isTrafficPublic: true,
    });
    // pending and hidden apps never leave the query, however busy; another model's calls do not count
    expect(shown).toEqual([
      {
        origin: "https://approved.example",
        name: "Approved App",
        tokens: 3000,
      },
      { origin: "https://small.example", name: "Small App", tokens: 10 },
    ]);
  });

  it("gives no token counts while traffic is not public", async () => {
    const shown = await apps.topAppsForModel({
      endpoints,
      since,
      now,
      isTrafficPublic: false,
    });
    expect(shown.map((app) => app.tokens)).toEqual([null, null]);
  });

  it("lists every app for staff, pending first, with its calls", async () => {
    const listed = await apps.listCatalogApps({ now });
    expect(listed[0]).toMatchObject({
      origin: "https://pending.example",
      status: "pending",
      suggestedTitle: "Famous App",
      requests: 9,
      tokens: 90000,
    });
    expect(listed.map((app) => app.origin)).toHaveLength(4);
  });

  it("approves only with a name, keeps before and after, and shows the app once approved", async () => {
    await expect(
      apps.changeCatalogApp({
        origin: "https://pending.example",
        status: "approved",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({ status: 400 });

    const changed = await apps.changeCatalogApp({
      origin: "https://pending.example",
      status: "approved",
      displayName: "  Real Name ",
      staffId: "staff",
    });
    expect(changed.before).toEqual({ displayName: null, status: "pending" });
    expect(changed.after).toEqual({
      displayName: "Real Name",
      status: "approved",
    });
    const shown = await apps.topAppsForModel({
      endpoints,
      since,
      now,
      isTrafficPublic: false,
    });
    expect(shown[0]).toMatchObject({
      origin: "https://pending.example",
      name: "Real Name",
    });

    // hidden again: gone from the page
    await apps.changeCatalogApp({
      origin: "https://pending.example",
      status: "hidden",
      staffId: "staff",
    });
    const after = await apps.topAppsForModel({
      endpoints,
      since,
      now,
      isTrafficPublic: false,
    });
    expect(after.map((app) => app.origin)).not.toContain(
      "https://pending.example",
    );
  });

  it("answers 404 for an app the gateway never reported", async () => {
    await expect(
      apps.changeCatalogApp({
        origin: "https://unknown.example",
        status: "hidden",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("accepts an origin only, and a status or a name", () => {
    for (const origin of [
      "https://x.example/path",
      "javascript:alert(1)",
      "https://u@x.example",
    ]) {
      expect(
        changeCatalogAppSchema.safeParse({ origin, status: "hidden" }).success,
      ).toBe(false);
    }
    expect(
      changeCatalogAppSchema.safeParse({ origin: "https://x.example" }).success,
    ).toBe(false);
  });
});
