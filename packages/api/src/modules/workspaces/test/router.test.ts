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

// The workspaces router as the web app calls it (SPEC B2): every route answers
// with JSON, since the web client reads each answer as JSON, and a member is
// refused what only the owner and admins may do. Real Postgres, an in-memory
// gateway. Skips without DATABASE_URL.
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
  const { workspacesRouter } = await import("../router");
  const app = new Hono()
    .route("/api/workspaces", workspacesRouter)
    .onError((error) =>
      Response.json(
        { code: error instanceof HttpException ? error.code : error.message },
        { status: error instanceof HttpException ? error.status : 500 },
      ),
    );
  const response = await app.request(`/api/workspaces${path}`, {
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

describe.skipIf(!adminUrl)("the workspaces router", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let gateway: ReturnType<typeof fakeGateway>;
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_wsrouter_${++seq}`;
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
    gateway = fakeGateway();
    gatewayRef.current = gateway.client;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("answers every change with JSON, and refuses a member what admins do", async () => {
    const org = await createOrganization();
    const created = await call("POST", `/${org}`, {
      json: { name: "Research", slug: "research", description: "" },
    });
    expect(created.status).toBe(201);
    const workspaceId = (created.body as { id: string }).id;
    const base = `/${org}/${workspaceId}`;

    expect(
      await call("PUT", `${base}/budgets`, {
        json: { window: "daily", limitMicroSar: 50_000 },
      }),
    ).toEqual({
      status: 200,
      body: { window: "daily", limitMicroSar: 50_000 },
    });
    expect(await call("DELETE", `${base}/budgets/daily`)).toEqual({
      status: 200,
      body: { window: "daily", isRemoved: true },
    });
    expect(
      await call("POST", `${base}/members`, {
        json: { userId: "user_member" },
      }),
    ).toEqual({ status: 200, body: { isMember: true } });

    // the member, now in Research, moves their own key into it
    const { createKey } = await import("../../keys/keys");
    const { apiKey } = await createKey(
      { organizationId: org, userId: "user_member", name: "mine" },
      gateway.client,
    );
    expect(
      await call("POST", `/${org}/keys/${apiKey.id}/move`, {
        role: "member",
        json: { workspaceId },
      }),
    ).toEqual({ status: 200, body: { workspaceId } });

    // what only the owner and admins do
    expect(
      (
        await call("PUT", `${base}/budgets`, {
          role: "member",
          json: { window: "daily", limitMicroSar: 50_000 },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call("DELETE", `${base}/members/user_admin`, { role: "member" }))
        .status,
    ).toBe(403);
    expect((await call("DELETE", base, { role: "member" })).status).toBe(403);

    // a workspace with a key cannot go; once the key is back in Default, it can
    expect((await call("DELETE", base)).status).toBe(409);
    const [defaults] = await sql<
      { id: string }[]
    >`select id from workspace where organization_id = ${org} and is_default`;
    await call("POST", `/${org}/keys/${apiKey.id}/move`, {
      json: { workspaceId: defaults?.id },
    });
    expect(await call("DELETE", `${base}/members/user_member`)).toEqual({
      status: 200,
      body: { isMember: false },
    });
    expect(await call("DELETE", base)).toEqual({
      status: 200,
      body: { isDeleted: true },
    });
  });
});
