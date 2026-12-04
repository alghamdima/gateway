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

// Budget policies as the web app and a customer's key meet them
// (docs/platform/plans/governance-and-broadcast.md, stage 2): who may change
// them, the plan they are in, their history, what follows a member or a key
// out of the workspace, and what GET /api/v1/key says of them. The credits
// plugin's own tests cover what a hold is refused for
// (apps/gateway/plugins/credits/budgetpolicy_test.go). Real Postgres, an
// in-memory gateway. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;
const SAR = 1_000_000;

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

/** A session for the user the test names by header: user_owner, user_admin, user_member or user_outsider. */
vi.mock("@workspace/auth/server", () => ({
  auth: {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => ({
        user: { id: `user_${headers.get("x-test-role") ?? "member"}` },
      }),
    },
  },
  clientIp: () => null,
  recordStaffAction: async () => undefined,
}));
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
  const { budgetPoliciesRouter } = await import("../router");
  const app = new Hono()
    .route("/api/budget-policies", budgetPoliciesRouter)
    .onError((error) =>
      Response.json(
        { code: error instanceof HttpException ? error.code : error.message },
        { status: error instanceof HttpException ? error.status : 500 },
      ),
    );
  const response = await app.request(`/api/budget-policies${path}`, {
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

describe.skipIf(!adminUrl)("budget policies", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let gateway: ReturnType<typeof fakeGateway>;
  let keys: typeof import("../../keys/keys");
  let seq = 0;

  /** An organization with an owner, an admin and a member, and a Research workspace the member is in. */
  const createOrganization = async () => {
    const id = `org_bp_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `user_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${userId}@example.com`}, true, now(), now()) on conflict do nothing`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${id}_${role}`}, ${id}, ${userId}, ${role}, now())`;
    }
    // guardrails are in the Business plan and up
    await sql`update account_plan set plan_id = 'business' where organization_id = ${id}`;
    const workspaceId = `ws_${id}`;
    await sql`insert into workspace (id, organization_id, name, slug) values (${workspaceId}, ${id}, 'Research', 'research')`;
    await sql`insert into workspace_member (workspace_id, user_id) values (${workspaceId}, 'user_member'), (${workspaceId}, 'user_admin')`;
    const [defaults] = await sql<
      { id: string }[]
    >`select id from workspace where organization_id = ${id} and is_default`;
    return {
      id,
      workspaceId,
      defaultWorkspaceId: defaults?.id ?? "",
      base: `/${id}/${workspaceId}`,
    };
  };

  const createKey = async (
    organizationId: string,
    workspaceId: string,
    userId: string,
  ) => {
    const created = await keys.createKey(
      { organizationId, userId, workspaceId, name: `key ${++seq}` },
      gateway.client,
    );
    const [row] = await sql<
      { virtual_key_id: string; created_at: Date }[]
    >`select virtual_key_id, created_at from api_key where id = ${created.apiKey.id}`;
    return {
      id: created.apiKey.id,
      virtualKeyId: row?.virtual_key_id ?? "",
      createdAt: row?.created_at ?? new Date(),
      prefix: created.apiKey.prefix,
    };
  };

  const createPolicy = async (
    base: string,
    name: string,
    limitMicroSar: number,
    resetInterval = "daily",
  ) => {
    const created = await call("POST", base, {
      json: { name, limitMicroSar, resetInterval },
    });
    expect(created.status).toBe(201);
    return (created.body as { id: string }).id;
  };

  const assign = (base: string, policyId: string, json: unknown) =>
    call("POST", `${base}/${policyId}/assignments`, { json });

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    keys = await import("../../keys/keys");
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values ('user_outsider', 'outsider', 'user_outsider@example.com', true, now(), now())`;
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

  it("is for the owner and admins: a member, and anyone outside the organization, is refused", async () => {
    const org = await createOrganization();
    const other = await createOrganization();
    const policyId = await createPolicy(org.base, "Daily 50", 50 * SAR);
    const fields = { name: "x", limitMicroSar: SAR, resetInterval: "weekly" };
    const subject = { type: "workspace" };

    for (const role of ["member", "outsider"]) {
      const answers = await Promise.all([
        call("GET", org.base, { role }),
        call("POST", org.base, { role, json: fields }),
        call("PATCH", `${org.base}/${policyId}`, { role, json: fields }),
        call("DELETE", `${org.base}/${policyId}`, { role }),
        call("POST", `${org.base}/${policyId}/assignments`, {
          role,
          json: subject,
        }),
        call("POST", `${org.base}/${policyId}/assignments/remove`, {
          role,
          json: subject,
        }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual(
        Array.from({ length: 6 }, () => 403),
      );
    }
    // an admin does all of it; the workspace of another organization is not found under theirs
    expect((await call("GET", org.base, { role: "admin" })).status).toBe(200);
    expect(
      (await call("GET", `/${org.id}/${other.workspaceId}`, { role: "admin" }))
        .status,
    ).toBe(404);
    // nor is a policy reached through another workspace, or put on another workspace's key
    expect(
      (
        await call(
          "PATCH",
          `/${org.id}/${org.defaultWorkspaceId}/${policyId}`,
          { json: fields },
        )
      ).status,
    ).toBe(404);
    const elsewhere = await createKey(
      org.id,
      org.defaultWorkspaceId,
      "user_owner",
    );
    expect(
      await assign(org.base, policyId, { type: "key", keyId: elsewhere.id }),
    ).toEqual({
      status: 404,
      body: { code: "organization:guardrails.budget.error.subjectNotFound" },
    });
    // the owner is in Default only: not a member of Research, so not a subject there
    expect(
      (
        await assign(org.base, policyId, {
          type: "member",
          userId: "user_owner",
        })
      ).status,
    ).toBe(404);
  });

  it("saves a policy with its history, and refuses a taken name and a limit or an interval that is not one", async () => {
    const org = await createOrganization();
    const created = await call("POST", org.base, {
      json: {
        name: " Daily 50 ",
        limitMicroSar: 50 * SAR,
        resetInterval: "daily",
      },
    });
    expect(created).toMatchObject({
      status: 201,
      body: { name: "Daily 50", limitMicroSar: 50 * SAR },
    });
    const policyId = (created.body as { id: string }).id;
    const same = {
      name: "Daily 50",
      limitMicroSar: SAR,
      resetInterval: "weekly",
    };
    expect(await call("POST", org.base, { json: same })).toEqual({
      status: 409,
      body: { code: "organization:guardrails.budget.error.nameTaken" },
    });
    for (const json of [
      { ...same, name: "a", limitMicroSar: -1 },
      // SAR, never a fraction of a halala, and never a float
      { ...same, name: "a", limitMicroSar: 1 },
      { ...same, name: "a", limitMicroSar: 1.5 * SAR + 0.5 },
      { ...same, name: "a", limitMicroSar: 4_000_001 * SAR },
      // a budget always resets: a cap for good is the key's own limit
      { ...same, name: "a", resetInterval: "lifetime" },
      { name: "a", limitMicroSar: SAR },
    ]) {
      expect((await call("POST", org.base, { json })).status).toBe(422);
    }
    // a limit of zero refuses every charged request, and is allowed
    await createPolicy(org.base, "Nothing", 0);

    await call("PATCH", `${org.base}/${policyId}`, {
      json: {
        name: "Weekly 80",
        limitMicroSar: 80 * SAR,
        resetInterval: "weekly",
      },
    });
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const other = await createPolicy(org.base, "Other", 5 * SAR, "monthly");
    await assign(org.base, other, { type: "member", userId: "user_member" });
    // a subject holds one budget policy: assigning another replaces it
    await assign(org.base, policyId, { type: "member", userId: "user_member" });
    await assign(org.base, policyId, { type: "key", keyId: key.id });
    await assign(org.base, policyId, { type: "workspace" });
    expect((await call("GET", org.base)).body).toEqual({
      policies: [
        expect.objectContaining({ name: "Nothing", assignments: [] }),
        expect.objectContaining({ id: other, assignments: [] }),
        expect.objectContaining({
          id: policyId,
          name: "Weekly 80",
          limitMicroSar: 80 * SAR,
          resetInterval: "weekly",
          assignments: [
            {
              memberUserId: "user_member",
              memberName: "member",
              keyId: null,
              keyName: null,
            },
            expect.objectContaining({ memberUserId: null, keyId: key.id }),
            {
              memberUserId: null,
              memberName: null,
              keyId: null,
              keyName: null,
            },
          ],
        }),
      ],
    });
    await call("POST", `${org.base}/${policyId}/assignments/remove`, {
      json: { type: "workspace" },
    });
    // taking off what is not on changes nothing and writes nothing
    await call("POST", `${org.base}/${policyId}/assignments/remove`, {
      json: { type: "workspace" },
    });
    await call("DELETE", `${org.base}/${policyId}`);

    const history = await sql<
      { kind: string; changed_by: string; before: unknown; after: unknown }[]
    >`select kind, changed_by, before, after from budget_policy_change where policy_id = ${policyId} order by id`;
    expect(history.map((row) => row.kind)).toEqual([
      "created",
      "updated",
      "assigned",
      "assigned",
      "assigned",
      "unassigned",
      "deleted",
    ]);
    expect(history[0]).toMatchObject({
      changed_by: "user_owner",
      before: null,
      after: {
        name: "Daily 50",
        limitMicroSar: 50 * SAR,
        resetInterval: "daily",
      },
    });
    expect(history[1]).toMatchObject({
      before: {
        name: "Daily 50",
        limitMicroSar: 50 * SAR,
        resetInterval: "daily",
      },
      after: {
        name: "Weekly 80",
        limitMicroSar: 80 * SAR,
        resetInterval: "weekly",
      },
    });
    // the one it replaced on the member is named
    expect(history[2]).toMatchObject({
      before: { memberUserId: "user_member", keyId: null, policyId: other },
      after: { memberUserId: "user_member", keyId: null },
    });
    expect(history[5]).toMatchObject({
      before: { memberUserId: null, keyId: null },
      after: null,
    });
    expect(history[6]).toMatchObject({
      before: {
        name: "Weekly 80",
        limitMicroSar: 80 * SAR,
        assignments: [
          { memberUserId: "user_member", keyId: null },
          { memberUserId: null, keyId: key.id },
        ],
      },
    });
    // the history cannot be rewritten
    await expect(
      sql`delete from budget_policy_change where policy_id = ${policyId}`,
    ).rejects.toThrow(/append-only/);
  });

  it("is in the plan: without it nothing is made, changed or assigned, what is assigned stays enforced and can be taken off", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Daily 50", 50 * SAR);
    await assign(org.base, policyId, { type: "workspace" });

    // the account moves to a plan without guardrails
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${org.id}`;
    const notInPlan = {
      status: 403,
      body: { code: "organization:plans.error.notInPlan.guardrails" },
    };
    const fields = {
      name: "Wider",
      limitMicroSar: 500 * SAR,
      resetInterval: "daily",
    };
    expect(await call("POST", org.base, { json: fields })).toEqual(notInPlan);
    expect(
      await call("PATCH", `${org.base}/${policyId}`, { json: fields }),
    ).toEqual(notInPlan);
    expect(
      await assign(org.base, policyId, {
        type: "member",
        userId: "user_member",
      }),
    ).toEqual(notInPlan);

    // a downgrade loosens nothing: the policy is still listed and still applies to the key
    expect((await call("GET", org.base)).status).toBe(200);
    expect(
      await sql`select scope, limit_micro_sar::text as "limit" from budget_policies_of_key(${key.virtualKeyId}) order by scope`,
    ).toEqual([
      { scope: "workspace_default_key", limit: String(50 * SAR) },
      { scope: "workspace_default_member", limit: String(50 * SAR) },
    ]);

    // taking a policy off, and deleting it, always work
    expect(
      (
        await call("POST", `${org.base}/${policyId}/assignments/remove`, {
          json: { type: "workspace" },
        })
      ).status,
    ).toBe(200);
    expect((await call("DELETE", `${org.base}/${policyId}`)).status).toBe(200);
    expect(
      await sql`select 1 from budget_policies_of_key(${key.virtualKeyId})`,
    ).toHaveLength(0);
  });

  it("follows a member out of the workspace and a key to another workspace, and keeps the history of what went with them", async () => {
    const org = await createOrganization();
    const mine = await createKey(org.id, org.workspaceId, "user_member");
    const gone = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Daily 50", 50 * SAR);
    for (const json of [
      { type: "member", userId: "user_member" },
      { type: "member", userId: "user_admin" },
      { type: "key", keyId: mine.id },
      { type: "key", keyId: gone.id },
    ]) {
      expect((await assign(org.base, policyId, json)).status).toBe(200);
    }
    const workspaces = await import("../../workspaces/workspaces");
    const owner = { userId: "user_owner", isManager: true };
    await workspaces.removeWorkspaceMember(
      {
        organizationId: org.id,
        workspaceId: org.workspaceId,
        memberUserId: "user_admin",
        viewer: owner,
      },
      gateway.client,
    );
    // the key's own policy belongs to the workspace it leaves
    await workspaces.moveKeyToWorkspace(
      {
        organizationId: org.id,
        keyId: mine.id,
        workspaceId: org.defaultWorkspaceId,
        viewer: owner,
      },
      gateway.client,
    );
    expect(
      await sql`select 1 from budget_policies_of_key(${mine.virtualKeyId})`,
    ).toHaveLength(0);
    // by whatever path a subject goes, the database writes the history
    await keys.deleteKey(org.id, gone.id, gateway.client);
    await sql`delete from member where organization_id = ${org.id} and user_id = 'user_member'`;
    expect(
      await sql`select before, changed_by from budget_policy_change
                 where policy_id = ${policyId} and kind = 'unassigned' order by id`,
    ).toEqual([
      {
        before: { memberUserId: "user_admin", keyId: null },
        changed_by: "user_owner",
      },
      {
        before: { memberUserId: null, keyId: mine.id },
        changed_by: "user_owner",
      },
      { before: { memberUserId: null, keyId: gone.id }, changed_by: null },
      {
        before: { memberUserId: "user_member", keyId: null },
        changed_by: null,
      },
    ]);
    expect(
      await sql`select 1 from budget_policy_assignment where policy_id = ${policyId}`,
    ).toHaveLength(0);
  });

  it("shows on GET /api/v1/key the budgets that apply to the key, each with its own count", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const sibling = await createKey(org.id, org.workspaceId, "user_member");
    const { describeKey } = await import("../../v1/queries");
    const describe = async () =>
      (
        await describeKey({
          id: key.id,
          organizationId: org.id,
          workspaceId: org.workspaceId,
          createdBy: "user_member",
          virtualKeyId: key.virtualKeyId,
          name: "key",
          prefix: key.prefix,
          limitMicroSar: null,
          limitReset: null,
          expiresAt: null,
          createdAt: key.createdAt,
        })
      ).data;
    expect((await describe()).budgets).toEqual([]);

    await assign(org.base, await createPolicy(org.base, "Default", 50 * SAR), {
      type: "workspace",
    });
    await assign(
      org.base,
      await createPolicy(org.base, "Member", 20 * SAR, "weekly"),
      { type: "member", userId: "user_member" },
    );
    await assign(
      org.base,
      await createPolicy(org.base, "Key", 5 * SAR, "monthly"),
      { type: "key", keyId: key.id },
    );
    // the key charged 2 and holds 1; the member's other key charged 4
    for (const [id, virtualKeyId, amount] of [
      ["a", key.virtualKeyId, 2 * SAR],
      ["b", sibling.virtualKeyId, 4 * SAR],
    ] as const) {
      await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id,
                                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values (${`${org.id}_${id}`}, ${org.id}, ${-amount}, 'usage', ${`${org.id}_${id}`}, ${virtualKeyId}, ${org.workspaceId}, 'user_member', 0, 3750000, 0, 3750000)`;
    }
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, virtual_key_id, workspace_id, member_user_id,
                                              usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`${org.id}_hold`}, ${org.id}, ${SAR}, now() + interval '1 minute', ${key.virtualKeyId}, ${org.workspaceId}, 'user_member', 3750000, 0, 3750000)`;

    const [ends] = await sql<
      { daily: string; weekly: string; monthly: string }[]
    >`
      select to_char(key_limit_window_end('daily', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as daily,
             to_char(key_limit_window_end('weekly', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as weekly,
             to_char(key_limit_window_end('monthly', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as monthly`;
    const data = await describe();
    const policy = (
      scope: string,
      limit: number,
      spend: number,
      interval: "daily" | "weekly" | "monthly",
    ) => ({
      scope,
      budget_id: null,
      limit_sar: limit,
      spend_sar: spend,
      remaining_sar: limit - spend,
      reset_interval: interval,
      resets_at: ends?.[interval],
      include_byok: false,
    });
    expect(data.budgets).toEqual([
      policy("workspace_default_member", 50, 7, "daily"),
      policy("workspace_default_key", 50, 3, "daily"),
      policy("member", 20, 7, "weekly"),
      // the key's own policy, under OpenRouter's name for it
      policy("api_key", 5, 3, "monthly"),
    ]);
    // none is spent: the one with the least left blocks first
    expect(data.effective_budget).toEqual(policy("api_key", 5, 3, "monthly"));
    // the same moment the key's own limit names for the same window
    expect(new Date(String(ends?.daily)).toISOString()).toBe(ends?.daily);
    expect(data.currency).toBe("SAR");
  });
});
