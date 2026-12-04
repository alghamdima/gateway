import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// The activity export (ACT-10): one CSV row per step of the period and group, from what was charged,
// and cells a spreadsheet cannot run. Real Postgres. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const SAR = 1_000_000;

describe("CSV cells", () => {
  it("quotes what needs it and keeps formulas as text", async () => {
    const { csvCell, plainSar } = await import("../csv");
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell('=HYPERLINK("http://x")')).toBe(
      `"'=HYPERLINK(""http://x"")"`,
    );
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe("-5"); // a number is a number
    expect(plainSar(12_500_000)).toBe("12.5");
    expect(plainSar(233)).toBe("0.000233");
    expect(plainSar(3 * SAR)).toBe("3");
    expect(plainSar(-1_500_000)).toBe("-1.5");
  });
});

/** A CSV as rows of cells (the tests keep commas out of their values). */
const rows = (csv: string) =>
  csv
    .replace(/^﻿/, "")
    .trim()
    .split("\r\n")
    .map((line) => line.split(","));

describe.skipIf(!adminUrl)("the activity export", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let exporter: typeof import("../export");
  const ORG = "org_export";

  /** A usage charge through a key, as the credits plugin writes it, `minutesAgo` minutes back. */
  let seq = 0;
  const charge = async (
    keyId: string,
    member: string,
    model: string,
    amount: number,
    minutesAgo: number,
  ) => {
    const id = `ex_${++seq}`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, member_user_id, metadata,
                                                 reasoning_tokens, cached_tokens, created_at,
                                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${id}, ${ORG}, ${-amount}, 'usage', ${id}, ${keyId}, ${member},
              ${sql.json({ provider: "openai", model, prompt_tokens: 100, completion_tokens: 50 })},
              5, 10, now() - make_interval(mins => ${minutesAgo}),
              ${Math.round(amount / 3.75)}, 3750000, 0, 3750000)`;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    exporter = await import("../export");
    await sql`insert into organization (id, name, slug, created_at) values (${ORG}, ${ORG}, ${ORG}, now())`;
    for (const [id, name] of [
      ["u_amal", "Amal"],
      ["u_badr", "Badr"],
    ] as const) {
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${id}, ${name}, ${`${id}@example.com`}, true, now(), now())`;
    }
    for (const [id, member, name] of [
      ["vk_a", "u_amal", "=cmd|' /C calc'!A0"],
      ["vk_b", "u_badr", "Badr's key"],
    ] as const) {
      await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, workspace_id)
        values (${id}, ${ORG}, ${member}, ${name}, ${id}, 'sk-test', ${id},
                (select id from workspace where organization_id = ${ORG} and is_default))`;
    }
    await charge("vk_a", "u_amal", "gpt-a", 2 * SAR, 10);
    await charge("vk_a", "u_amal", "gpt-a", 1 * SAR, 12);
    await charge("vk_b", "u_badr", "gpt-b", 500_000, 15);
    // two days back: outside a day, inside a month
    await charge("vk_b", "u_badr", "gpt-b", 4 * SAR, 2 * 24 * 60);
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("sums a period by model, the header first, the cost in plain SAR", async () => {
    const csv = await exporter.exportActivityCsv({
      organizationId: ORG,
      period: "day",
      groupBy: "model",
    });
    expect(csv.startsWith("﻿")).toBe(true);
    const [header, ...body] = rows(csv);
    expect(header).toEqual([
      "period_start",
      "group",
      "provider",
      "requests",
      "prompt_tokens",
      "completion_tokens",
      "reasoning_tokens",
      "cached_tokens",
      "cost_sar",
    ]);
    // by model over the day, ignoring the hour each fell in
    const byModel = new Map<string, number[]>();
    for (const row of body) {
      const known = byModel.get(row[1] ?? "") ?? [0, 0, 0];
      byModel.set(row[1] ?? "", [
        (known[0] ?? 0) + Number(row[3]),
        (known[1] ?? 0) + Number(row[4]),
        (known[2] ?? 0) + Number(row[8]),
      ]);
      expect(row[2]).toBe("openai");
      expect(row[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00$/);
    }
    expect(byModel.get("gpt-a")).toEqual([2, 200, 3]);
    expect(byModel.get("gpt-b")).toEqual([1, 100, 0.5]);
  });

  it("reaches back a month by day, and groups by key and by member", async () => {
    const month = rows(
      await exporter.exportActivityCsv({
        organizationId: ORG,
        period: "month",
        groupBy: "member",
      }),
    ).slice(1);
    expect(
      month.every((row) => /^\d{4}-\d{2}-\d{2}T00:00$/.test(row[0] ?? "")),
    ).toBe(true);
    const spent = (name: string) =>
      month
        .filter((row) => row[1] === name)
        .reduce((sum, row) => sum + Number(row[8]), 0);
    expect(spent("Amal")).toBe(3);
    expect(spent("Badr")).toBe(4.5);

    const csv = await exporter.exportActivityCsv({
      organizationId: ORG,
      period: "day",
      groupBy: "key",
    });
    // a key named as a formula stays text in a spreadsheet
    expect(csv).toContain(",'=cmd|' /C calc'!A0,");
    expect(csv).not.toContain(",=cmd");
    expect(csv).toContain("Badr's key");
  });

  it("narrows to one member when asked, and leaves another organization out", async () => {
    await sql`insert into organization (id, name, slug, created_at) values ('org_other', 'o', 'o', now())`;
    const csv = await exporter.exportActivityCsv({
      organizationId: ORG,
      period: "month",
      groupBy: "member",
      scope: { createdBy: "u_amal" },
    });
    const body = rows(csv).slice(1);
    expect(new Set(body.map((row) => row[1]))).toEqual(new Set(["Amal"]));
    const other = rows(
      await exporter.exportActivityCsv({
        organizationId: "org_other",
        period: "year",
        groupBy: "model",
      }),
    );
    expect(other).toHaveLength(1); // the header only
  });
});
