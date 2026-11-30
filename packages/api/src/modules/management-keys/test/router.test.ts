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

// The management keys router as the web app calls it (KEYS-07): only the
// owner and admins list, make, stop and delete management keys; every route
// answers with JSON and the value is returned once. Real Postgres. Skips
// without DATABASE_URL.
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
  const { managementKeysRouter } = await import("../router");
  const app = new Hono()
    .route("/api/management-keys", managementKeysRouter)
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
  const body: unknown = await response.json();
  return { status: response.status, body };
};

describe.skipIf(!adminUrl)("the management keys router", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  const ORG = "org_mkrouter";

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    await sql`insert into organization (id, name, slug, created_at) values (${ORG}, ${ORG}, ${ORG}, now())`;
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${ORG}`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `user_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${userId}@example.com`}, true, now(), now()) on conflict do nothing`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${role}`}, ${ORG}, ${userId}, ${role}, now())`;
    }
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

  it("lets an admin make, list, stop and delete a management key, and refuses a member every route", async () => {
    const made = await call("POST", `/management-keys/${ORG}`, {
      role: "admin",
      json: { name: "ci", access: "read_only", expiry: "30d" },
    });
    expect(made.status).toBe(201);
    const { key, managementKey } = made.body as {
      key: string;
      managementKey: { id: string; access: string; createdBy: string };
    };
    expect(key.startsWith("sk-mgmt-")).toBe(true);
    expect(managementKey).toMatchObject({
      access: "read_only",
      createdBy: "user_admin",
    });

    const listed = await call("GET", `/management-keys/${ORG}`, {
      role: "owner",
    });
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(key);
    expect(listed.body).toMatchObject([{ id: managementKey.id, name: "ci" }]);

    const asMember = { role: "member" };
    expect(
      await call("GET", `/management-keys/${ORG}`, asMember),
    ).toMatchObject({ status: 403 });
    expect(
      await call("POST", `/management-keys/${ORG}`, {
        ...asMember,
        json: { name: "no", access: "read_write", expiry: "30d" },
      }),
    ).toMatchObject({ status: 403 });
    expect(
      await call("PATCH", `/management-keys/${ORG}/${managementKey.id}`, {
        ...asMember,
        json: { disabled: true },
      }),
    ).toMatchObject({ status: 403 });
    expect(
      await call(
        "DELETE",
        `/management-keys/${ORG}/${managementKey.id}`,
        asMember,
      ),
    ).toMatchObject({ status: 403 });

    const stopped = await call(
      "PATCH",
      `/management-keys/${ORG}/${managementKey.id}`,
      {
        role: "admin",
        json: { disabled: true },
      },
    );
    expect(stopped.status).toBe(200);
    expect(
      (stopped.body as { disabledAt: string | null }).disabledAt,
    ).not.toBeNull();

    expect(
      await call("DELETE", `/management-keys/${ORG}/${managementKey.id}`, {
        role: "owner",
      }),
    ).toEqual({ status: 200, body: { isDeleted: true } });
    expect(
      await call("DELETE", `/management-keys/${ORG}/${managementKey.id}`, {
        role: "owner",
      }),
    ).toMatchObject({ status: 404 });
  });

  it("refuses a management key on a plan without it, and an unknown workspace", async () => {
    await sql`update account_plan set plan_id = 'free' where organization_id = ${ORG}`;
    expect(
      await call("POST", `/management-keys/${ORG}`, {
        json: { name: "free", access: "read_write", expiry: "30d" },
      }),
    ).toMatchObject({
      status: 403,
      body: { code: "organization:plans.error.notInPlan.managementKeys" },
    });
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${ORG}`;
    expect(
      await call("POST", `/management-keys/${ORG}`, {
        json: {
          name: "elsewhere",
          access: "read_write",
          expiry: "30d",
          workspaceId: "ws_nowhere",
        },
      }),
    ).toMatchObject({ status: 404 });
  });
});
