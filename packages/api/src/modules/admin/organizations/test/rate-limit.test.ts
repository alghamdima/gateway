import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { canAccessAdminRoute, findAccessRule } from "../../access";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Needs real Postgres: the plan's limits, the organization's own and their checks.
// What a limit does to a request is in the credits plugin's tests and rate-limits.e2e.
// Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

describe.skipIf(!adminUrl)("organization rate limits", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let rateLimit: typeof import("../rate-limit");
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_rl_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    return id;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    rateLimit = await import("../rate-limit");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("every plan starts with request limits, so no account is unlimited by default", async () => {
    const plans = await sql<
      {
        id: string;
        rps: number | null;
        rpm: number | null;
        tpm: string | null;
      }[]
    >`select id, requests_per_second as rps, requests_per_minute as rpm, tokens_per_minute as tpm from plan`;
    expect(plans).toHaveLength(4);
    for (const plan of plans) {
      expect(plan.rps).toBeGreaterThan(0);
      expect(plan.rpm).toBeGreaterThan(0);
      // no token limit to start with, as OpenRouter (migration 0071)
      expect(plan.tpm).toBeNull();
    }
  });

  it("a new organization follows its plan's limits", async () => {
    const org = await createOrganization();
    const [plan] = await sql<
      {
        id: string;
        name: string;
        rps: number;
        rpm: number;
        tpm: string | null;
      }[]
    >`select p.id, p.name, p.requests_per_second as rps, p.requests_per_minute as rpm, p.tokens_per_minute as tpm
        from account_plan a join plan p on p.id = a.plan_id where a.organization_id = ${org}`;
    expect(await rateLimit.getOrganizationRateLimit(org)).toEqual({
      own: null,
      plan: {
        id: plan?.id,
        name: plan?.name,
        requestsPerSecond: plan?.rps,
        requestsPerMinute: plan?.rpm,
        tokensPerMinute: null,
      },
    });
  });

  it("its own limits replace the plan's, are changed, and are removed", async () => {
    const org = await createOrganization();
    const first = await rateLimit.setOrganizationRateLimit({
      organizationId: org,
      staffId: "staff_1",
      requestsPerSecond: 50,
      requestsPerMinute: 600,
      tokensPerMinute: null,
    });
    expect(first).toEqual({
      before: null,
      after: {
        requestsPerSecond: 50,
        requestsPerMinute: 600,
        tokensPerMinute: null,
      },
    });
    const read = await rateLimit.getOrganizationRateLimit(org);
    expect(read.own).toMatchObject({
      requestsPerSecond: 50,
      requestsPerMinute: 600,
      tokensPerMinute: null,
      updatedBy: "staff_1",
    });
    // the plan's are still shown beside it
    expect(read.plan.requestsPerMinute).toBeGreaterThan(0);

    const second = await rateLimit.setOrganizationRateLimit({
      organizationId: org,
      staffId: "staff_2",
      requestsPerSecond: null,
      requestsPerMinute: null,
      tokensPerMinute: null,
    });
    // nothing set is no limit at all, and is still its own row
    expect(second.before).toEqual(first.after);
    expect((await rateLimit.getOrganizationRateLimit(org)).own).toMatchObject({
      requestsPerSecond: null,
      requestsPerMinute: null,
      tokensPerMinute: null,
      updatedBy: "staff_2",
    });

    expect(await rateLimit.removeOrganizationRateLimit(org)).toEqual({
      before: second.after,
      after: null,
    });
    expect((await rateLimit.getOrganizationRateLimit(org)).own).toBeNull();
    // removing what is not there changes nothing
    expect(await rateLimit.removeOrganizationRateLimit(org)).toEqual({
      before: null,
      after: null,
    });
  });

  it("refuses an organization that does not exist", async () => {
    await expect(
      rateLimit.setOrganizationRateLimit({
        organizationId: "org_missing",
        staffId: "s",
        requestsPerSecond: null,
        requestsPerMinute: 10,
        tokensPerMinute: null,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      rateLimit.getOrganizationRateLimit("org_missing"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("is a check in the database too: zero is refused on an organization and on a plan", async () => {
    const org = await createOrganization();
    await expect(
      sql`insert into organization_rate_limit (organization_id, requests_per_minute, updated_by) values (${org}, 0, 's')`,
    ).rejects.toMatchObject({
      constraint_name: "organization_rate_limit_requests_positive",
    });
    await expect(
      sql`insert into organization_rate_limit (organization_id, requests_per_second, updated_by) values (${org}, 0, 's')`,
    ).rejects.toMatchObject({
      constraint_name: "organization_rate_limit_second_positive",
    });
    await expect(
      sql`update plan set requests_per_second = 0 where id = 'free'`,
    ).rejects.toMatchObject({ constraint_name: "plan_rate_limits" });
  });

  it("the credits plugin's role may read the limits and keep the counts, and nothing more", async () => {
    const grants = await sql<{ table_name: string; privilege_type: string }[]>`
      select table_name, privilege_type from information_schema.role_table_grants
       where grantee = 'gateway_ledger' and table_name = 'rate_limit_usage' order by privilege_type`;
    expect(grants.map((grant) => grant.privilege_type)).toEqual([
      "INSERT",
      "SELECT",
      "UPDATE",
    ]);
    const columns = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name from information_schema.column_privileges
       where grantee = 'gateway_ledger' and table_name in ('plan', 'organization_rate_limit')
         and privilege_type = 'SELECT' order by table_name, column_name`;
    expect(columns.map((c) => `${c.table_name}.${c.column_name}`)).toEqual([
      "organization_rate_limit.organization_id",
      "organization_rate_limit.requests_per_minute",
      "organization_rate_limit.requests_per_second",
      "organization_rate_limit.tokens_per_minute",
      "plan.id",
      "plan.is_default",
      "plan.requests_per_minute",
      "plan.requests_per_second",
      "plan.tokens_per_minute",
    ]);
  });
});

describe("who may set an organization's rate limits", () => {
  const path = "/organizations/o1/rate-limit";

  it("only staff who may update organizations, and each change is audited", () => {
    expect(findAccessRule("PUT", path)?.audit).toEqual({
      action: "organization.rate-limit",
      target: "organization",
    });
    expect(findAccessRule("DELETE", path)?.audit).toEqual({
      action: "organization.rate-limit-remove",
      target: "organization",
    });
    for (const method of ["PUT", "DELETE"]) {
      expect(canAccessAdminRoute({ role: "admin" }, method, path)).toBe(true);
      expect(canAccessAdminRoute({ role: "finance" }, method, path)).toBe(
        false,
      );
      expect(canAccessAdminRoute({ role: "support" }, method, path)).toBe(
        false,
      );
    }
    // reading it is reading the organization
    expect(canAccessAdminRoute({ role: "support" }, "GET", path)).toBe(true);
  });
});
