import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// The catalog settings row and its append-only history, against real
// Postgres. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

/** The free-model settings migration 0061 starts with (SPEC C3, as OpenRouter's). */
const FREE = {
  isFreeModelsEnabled: true,
  freeDailyRequests: 50,
  freeDailyRequestsBought: 1000,
  // what migration 0096 starts the minute's limit with (as OpenRouter's)
  freeRequestsPerMinute: 20,
  freeBoughtThresholdMicroSar: 37_500_000,
  freeMaxOutputTokens: 4096,
  freeMaxInputTokens: 8192,
  transcriptionMinBytesPerSecond: 750,
  // what migration 0087 starts batches with (C8)
  batchHoldHours: 48,
  batchMaxRequests: 50_000,
  batchKeepDays: 30,
  // what migration 0089 starts videos with
  videoHoldHours: 24,
};

describe.skipIf(!adminUrl)("catalog settings (CAT-11)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let settings: typeof import("../settings");

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;

    sql = (await import("postgres")).default(database.url, { max: 2 });
    settings = await import("../settings");
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values ('staff', 'Staff', 'staff@example.com', true, now(), now())`;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("starts at 20 answered calls, with traffic volume not public, and free models as OpenRouter's", async () => {
    expect(await settings.getCatalogSettings()).toMatchObject({
      minCallsForStats: 20,
      isTrafficPublic: false,
      ...FREE,
    });
  });

  it("records a change with before, after and who made it", async () => {
    const change = await settings.updateCatalogSettings({
      minCallsForStats: 50,
      isTrafficPublic: true,
      ...FREE,
      isFreeModelsEnabled: false,
      freeMaxOutputTokens: 1024,
      staffId: "staff",
    });

    const before = { minCallsForStats: 20, isTrafficPublic: false, ...FREE };
    const after = {
      minCallsForStats: 50,
      isTrafficPublic: true,
      ...FREE,
      isFreeModelsEnabled: false,
      freeMaxOutputTokens: 1024,
    };
    expect(change.before).toEqual(before);
    expect(change.after).toEqual(after);
    expect(await settings.getCatalogSettingsChanges()).toMatchObject([
      {
        before,
        after,
        changedBy: "staff",
        changedByEmail: "staff@example.com",
      },
    ]);
  });

  it("keeps the change history append-only", async () => {
    await expect(sql`delete from catalog_settings_change`).rejects.toThrow(
      /append-only/,
    );
  });

  it("refuses zero calls and a number beyond the ceiling in the database", async () => {
    for (const minCallsForStats of [0, 1_000_001]) {
      await expect(
        settings.updateCatalogSettings({
          minCallsForStats,
          isTrafficPublic: false,
          ...FREE,
          staffId: "staff",
        }),
      ).rejects.toThrow(/catalog_settings/);
    }
  });

  it("refuses a limit once credit is bought lower than the limit before (in the database)", async () => {
    await expect(
      settings.updateCatalogSettings({
        minCallsForStats: 20,
        isTrafficPublic: false,
        ...FREE,
        freeDailyRequests: 100,
        freeDailyRequestsBought: 50,
        staffId: "staff",
      }),
    ).rejects.toThrow(/catalog_settings/);
  });
});
