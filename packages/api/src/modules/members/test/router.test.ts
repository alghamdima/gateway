import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { fakeGateway } from "../../keys/test/fake-gateway";

import type { TestDatabase } from "@workspace/db/testing";
import type { GatewayClient } from "@workspace/gateway-client/server";
import type postgres from "postgres";

// The members router and the members list as the web app calls them (SPEC
// C2): every route answers with JSON, a member is refused another's profile
// and every budget change, and the list carries figures by role. Real
// Postgres, an in-memory gateway. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const gatewayRef = vi.hoisted(() => ({
  current: undefined as GatewayClient | undefined,
}));

vi.mock("@workspace/gateway-client/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/gateway-client/server")>();
  return {
    ...actual,
    getGateway: () => {
      if (!gatewayRef.current) {
        throw new Error("no gateway for this test");
      }
      return gatewayRef.current;
    },
  };
});

/** A session for the user the test names by header: user_owner, user_admin or user_member. */
vi.mock("@workspace/auth/server", async () => {
  const { roles } = await import("@workspace/auth");
  const roleOf = (headers: Headers) =>
    (headers.get("x-test-role") ?? "member") as keyof typeof roles;
  return {
    auth: {
      api: {
        getSession: async ({ headers }: { headers: Headers }) => ({
          user: { id: `user_${roleOf(headers)}` },
        }),
        // the organization router's membership check, read from the test database
        listMembers: async ({
          query,
        }: {
          query: { organizationId: string; filterValue: string };
        }) => {
          const { and, eq } = await import("@workspace/db");
          const { member } = await import("@workspace/db/schema");
          const { db } = await import("@workspace/db/server");
          return {
            members: await db
              .select()
              .from(member)
              .where(
                and(
                  eq(member.organizationId, query.organizationId),
                  eq(member.userId, query.filterValue),
                ),
              ),
          };
        },
        hasPermission: async ({
          body,
          headers,
        }: {
          body: { permissions: Record<string, string[]> };
          headers: Headers;
        }) => ({
          success: roles[roleOf(headers)].authorize(body.permissions).success,
        }),
      },
    },
    clientIp: () => null,
    recordStaffAction: async () => undefined,
  };
});
vi.mock("@workspace/i18n", async () => {
  const z = await import("zod");
  return { getValidationLocale: () => z.locales.en };
});
vi.mock("@workspace/i18n/server", () => ({ getLocaleFromRequest: () => "en" }));

const call = async (
  method: string,
  path: string,
  { role = "owner", json }: { role?: string; json?: unknown } = {},
) => {
  const { Hono } = await import("hono");
  const { HttpException } = await import("@workspace/shared/utils");
  const { membersRouter } = await import("../router");
  const { organizationRouter } = await import("../../organization/router");
  const app = new Hono()
    .route("/api/members", membersRouter)
    .route("/api/organization", organizationRouter)
    .onError((error) =>
      Response.json(
        { code: error instanceof HttpException ? error.code : error.message },
        { status: error instanceof HttpException ? error.status : 500 },
      ),
    );
  const response = await app.request(`/api${path}`, {
    method,
    headers: {
      "x-test-role": role,
      ...(json === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  // what the web client does with every answer
  const body: unknown = await response.json();
  return { status: response.status, body };
};

describe.skipIf(!adminUrl)("the members router", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let seq = 0;
  const SAR = 1_000_000;

  const createOrganization = async () => {
    const id = `org_mbrouter_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `user_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${userId}@example.com`}, true, now(), now()) on conflict do nothing`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${id}_${role}`}, ${id}, ${userId}, ${role}, now())`;
    }
    return id;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
  });

  beforeEach(() => {
    gatewayRef.current = fakeGateway().client;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("sets, reads and removes a member's budget with JSON answers, and refuses a member", async () => {
    const org = await createOrganization();
    const budget = { window: "daily", limitMicroSar: 5 * SAR };

    expect(
      await call("PUT", `/members/${org}/user_member/budgets`, {
        json: budget,
      }),
    ).toEqual({ status: 200, body: { isSet: true } });
    expect(
      await call("PUT", `/members/${org}/user_admin/budgets`, {
        role: "member",
        json: budget,
      }),
    ).toMatchObject({ status: 403 });

    const own = await call("GET", `/members/${org}/user_member?days=7`, {
      role: "member",
    });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({
      member: { userId: "user_member", isYou: true },
      budgets: [{ window: "daily", limitMicroSar: 5 * SAR, spentMicroSar: 0 }],
    });
    expect(
      await call("GET", `/members/${org}/user_admin`, { role: "member" }),
    ).toMatchObject({ status: 403 });
    expect(
      await call("GET", `/members/${org}/user_member?days=12`, {
        role: "owner",
      }),
    ).toMatchObject({ status: 422 });

    expect(
      await call("DELETE", `/members/${org}/user_member/budgets/hourly`),
    ).toMatchObject({ status: 404 });
    expect(
      await call("DELETE", `/members/${org}/user_member/budgets/daily`, {
        role: "member",
      }),
    ).toMatchObject({ status: 403 });
    expect(
      await call("DELETE", `/members/${org}/user_member/budgets/daily`),
    ).toEqual({ status: 200, body: { isRemoved: true } });
  });

  it("refuses someone outside the organization", async () => {
    const org = await createOrganization();
    await sql`delete from member where organization_id = ${org} and user_id = 'user_member'`;
    expect(
      await call("GET", `/members/${org}/user_owner`, { role: "member" }),
    ).toMatchObject({ status: 403 });
  });

  it("adds each member's figures to the members list: everyone's for admins, their own for a member", async () => {
    const org = await createOrganization();
    const asAdmin = await call(
      "GET",
      `/organization/${org}/members?period=all`,
      { role: "admin" },
    );
    expect(asAdmin.status).toBe(200);
    const rows = (
      asAdmin.body as { data: { userId: string; figures: unknown }[] }
    ).data;
    expect(rows.find((row) => row.userId === "user_owner")?.figures).toEqual({
      keys: 0,
      workspaces: 1,
      spend: 0,
    });
    const asMember = await call("GET", `/organization/${org}/members`, {
      role: "member",
    });
    const memberRows = asMember.body as {
      data: { userId: string; figures: unknown }[];
      unattributedSpend: unknown;
    };
    expect(
      memberRows.data.find((row) => row.userId === "user_owner")?.figures,
    ).toBeNull();
    expect(
      memberRows.data.find((row) => row.userId === "user_member")?.figures,
    ).not.toBeNull();
    expect(memberRows.unattributedSpend).toBeNull();
  });
});
