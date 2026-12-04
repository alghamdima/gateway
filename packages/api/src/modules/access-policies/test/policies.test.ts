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
import type {
  GatewayClient,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// Access policies as the web app and a customer's key meet them
// (docs/platform/plans/governance-and-broadcast.md, stage 1): who may change
// them, what each change writes to the gateway for which keys, and what
// GET /api/v1/models lists for a key. Real Postgres, an in-memory gateway.
// Skips without DATABASE_URL.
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
  const { accessPoliciesRouter } = await import("../router");
  const app = new Hono()
    .route("/api/access-policies", accessPoliciesRouter)
    .onError((error) =>
      Response.json(
        { code: error instanceof HttpException ? error.code : error.message },
        { status: error instanceof HttpException ? error.status : 500 },
      ),
    );
  const response = await app.request(`/api/access-policies${path}`, {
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

const GPT_4O = "openai/gpt-4o";
const MINI = "openai/gpt-4o-mini";
const CLAUDE = "anthropic/claude";

const OPEN: VirtualKeyAccess = { allowAll: true };
const only = (
  ...providers: [provider: string, keyIds: string[], models?: string[]][]
): VirtualKeyAccess => ({
  allowAll: false,
  providers: providers.map(([provider, keyIds, models]) => ({
    provider,
    keyIds,
    ...(models ? { models } : {}),
  })),
});

/** A promise the test opens by hand, to hold the gateway in the middle of a call. */
const gate = () => {
  const opened = { resolve: () => undefined as void };
  const promise = new Promise<void>((resolve) => {
    opened.resolve = resolve;
  });
  return { promise, resolve: () => opened.resolve() };
};

/**
 * What a key under an access policy is sent when the data policy is open:
 * every provider the gateway has, on all its keys. Under a list of models each
 * serves the models named for it, none where nothing is named; a provider the
 * policy does not allow is marked excluded.
 */
const under = (
  models: Record<string, string[]> | null,
  excluded: string[] = [],
): VirtualKeyAccess => ({
  allowAll: false,
  providers: ["anthropic", "azure", "openai"].map((provider) => ({
    provider,
    keyIds: ["*"],
    ...(excluded.includes(provider)
      ? { isExcluded: true }
      : models
        ? { models: models[provider] ?? [] }
        : {}),
  })),
});

describe.skipIf(!adminUrl)("access policies", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let gateway: ReturnType<typeof fakeGateway>;
  let keys: typeof import("../../keys/keys");
  let seq = 0;

  /** An organization with an owner, an admin and a member, and a Research workspace the member is in. */
  const createOrganization = async () => {
    const id = `org_ap_${++seq}`;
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

  /** A key in the gateway and here; returns the gateway's id of it and its secret. */
  const createKey = async (
    organizationId: string,
    workspaceId: string,
    userId: string | null,
  ) => {
    const created = await keys.createKey(
      {
        organizationId,
        userId: userId ?? "user_owner",
        workspaceId,
        name: `key ${++seq}`,
      },
      gateway.client,
    );
    if (userId === null) {
      // as a key a management key made without naming a member: the organization's own
      await sql`update api_key set created_by = null, created_by_management_key_id = 'mk_1' where id = ${created.apiKey.id}`;
    }
    const [row] = await sql<
      { virtual_key_id: string }[]
    >`select virtual_key_id from api_key where id = ${created.apiKey.id}`;
    return {
      id: created.apiKey.id,
      virtualKeyId: row?.virtual_key_id ?? "",
      secret: created.key,
    };
  };

  const createPolicy = async (
    base: string,
    name: string,
    allowedModels: string[] | null,
    allowedProviders: string[] | null = null,
  ) => {
    const created = await call("POST", base, {
      json: { name, allowedModels, allowedProviders },
    });
    expect(created.status).toBe(201);
    return (created.body as { id: string }).id;
  };

  /** What the gateway was told since the last look, by virtual key. */
  const pushed = () => {
    const writes = Object.fromEntries(gateway.state.access);
    gateway.state.access.length = 0;
    return writes;
  };

  beforeAll(async () => {
    const { createTestDatabase, publishCatalogModel } =
      await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    keys = await import("../../keys/keys");
    await publishCatalogModel(database.url, "openai", "gpt-4o");
    await publishCatalogModel(database.url, "openai", "gpt-4o-mini");
    await publishCatalogModel(database.url, "anthropic", "claude");
    // another provider's deployment of gpt-4o, not yet an endpoint of it
    await publishCatalogModel(database.url, "azure", "gpt-4o-eu");
    await sql`insert into catalog_model (id, name, status) values ('openai/unreleased', 'unreleased', 'draft')`;
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values ('user_outsider', 'outsider', 'user_outsider@example.com', true, now(), now())`;
    for (const [provider, model] of [
      ["openai", "gpt-4o"],
      ["openai", "gpt-4o-mini"],
      ["anthropic", "claude"],
      ["azure", "gpt-4o-eu"],
    ]) {
      await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, source, created_by)
        values (${provider ?? ""}, ${model ?? ""}, now(), '0.000001', '0.000002', 'manual', 'staff_1')`;
    }
  });

  beforeEach(async () => {
    gateway = fakeGateway();
    gateway.state.providerKeys = [
      { id: "k_openai", name: "openai", provider: "openai", isEnabled: true },
      { id: "k_azure", name: "azure", provider: "azure", isEnabled: true },
      {
        id: "k_anthropic",
        name: "anthropic",
        provider: "anthropic",
        isEnabled: true,
      },
    ];
    gateway.state.models = [
      ["openai", "gpt-4o", "k_openai"],
      ["openai", "gpt-4o-mini", "k_openai"],
      ["anthropic", "claude", "k_anthropic"],
      ["azure", "gpt-4o-eu", "k_azure"],
    ].map(([provider = "", name = "", keyId = ""]) => ({
      provider,
      name,
      accessible_by_keys: [keyId],
    }));
    gatewayRef.current = gateway.client;
    (await import("../../v1/models")).clearModelCache();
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
    const policyId = await createPolicy(org.base, "Only GPT", [GPT_4O]);
    const fields = { name: "x", allowedModels: null, allowedProviders: null };
    const subject = { type: "workspace" };

    for (const role of ["member", "outsider"]) {
      const answers = await Promise.all([
        call("GET", org.base, { role }),
        call("POST", org.base, { role, json: fields }),
        call("POST", `${org.base}/preview`, { role, json: fields }),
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
        Array.from({ length: 7 }, () => 403),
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
          {
            json: fields,
          },
        )
      ).status,
    ).toBe(404);
    const elsewhere = await createKey(org.id, org.defaultWorkspaceId, null);
    expect(
      await call("POST", `${org.base}/${policyId}/assignments`, {
        json: { type: "key", keyId: elsewhere.id },
      }),
    ).toEqual({
      status: 404,
      body: { code: "organization:guardrails.error.subjectNotFound" },
    });
    // the owner is in Default only: not a member of Research, so not a subject there
    expect(
      (
        await call("POST", `${org.base}/${policyId}/assignments`, {
          json: { type: "member", userId: "user_owner" },
        })
      ).status,
    ).toBe(404);
    expect(pushed()).toEqual({});
  });

  it("saves a policy with its history, and refuses a taken name, an unknown model and an unknown provider", async () => {
    const org = await createOrganization();
    const created = await call("POST", org.base, {
      json: {
        name: " Only GPT ",
        allowedModels: [GPT_4O, GPT_4O],
        allowedProviders: [],
      },
    });
    expect(created).toMatchObject({
      status: 201,
      // trimmed, no repeats, and an empty list is no restriction
      body: {
        name: "Only GPT",
        allowedModels: [GPT_4O],
        allowedProviders: null,
      },
    });
    const policyId = (created.body as { id: string }).id;
    const same = {
      name: "Only GPT",
      allowedModels: null,
      allowedProviders: null,
    };
    expect(await call("POST", org.base, { json: same })).toEqual({
      status: 409,
      body: { code: "organization:guardrails.error.nameTaken" },
    });
    for (const [json, reason] of [
      [
        { ...same, name: "a", allowedModels: ["openai/nothing"] },
        "unknownModel",
      ],
      // a draft is not yet anyone's to name
      [
        { ...same, name: "b", allowedModels: ["openai/unreleased"] },
        "unknownModel",
      ],
      [{ ...same, name: "c", allowedProviders: ["nobody"] }, "unknownProvider"],
    ] as const) {
      expect(await call("POST", org.base, { json })).toEqual({
        status: 422,
        body: { code: `organization:guardrails.error.${reason}` },
      });
    }

    await call("PATCH", `${org.base}/${policyId}`, {
      json: {
        name: "GPT and Claude",
        allowedModels: [GPT_4O, CLAUDE],
        allowedProviders: ["openai"],
      },
    });
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "member", userId: "user_member" },
    });
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
      policies: [
        {
          id: policyId,
          name: "GPT and Claude",
          allowedModels: [GPT_4O, CLAUDE],
          allowedProviders: ["openai"],
          assignments: [
            { memberUserId: "user_member", memberName: "member", keyId: null },
          ],
        },
      ],
    });
    await call("DELETE", `${org.base}/${policyId}`);
    expect((await call("GET", org.base)).body).toMatchObject({ policies: [] });

    const history = await sql<
      { kind: string; changed_by: string; before: unknown; after: unknown }[]
    >`select kind, changed_by, before, after from access_policy_change where policy_id = ${policyId} order by id`;
    expect(history.map((row) => row.kind)).toEqual([
      "created",
      "updated",
      "assigned",
      "deleted",
    ]);
    expect(history[1]).toMatchObject({
      changed_by: "user_owner",
      before: {
        name: "Only GPT",
        allowedModels: [GPT_4O],
        allowedProviders: null,
      },
      after: { name: "GPT and Claude", allowedProviders: ["openai"] },
    });
    // the history cannot be rewritten
    await expect(
      sql`delete from access_policy_change where policy_id = ${policyId}`,
    ).rejects.toThrow(/append-only/);
  });

  it("writes to the gateway what each key may reach, for the keys a change touches and only those", async () => {
    const org = await createOrganization();
    const mine = await createKey(org.id, org.workspaceId, "user_member");
    const admins = await createKey(org.id, org.workspaceId, "user_admin");
    const nobodys = await createKey(org.id, org.workspaceId, null);
    const elsewhere = await createKey(
      org.id,
      org.defaultWorkspaceId,
      "user_member",
    );
    // with no policy, a key is made open and nothing more is written
    expect(gateway.state.keys.get(mine.virtualKeyId)?.access).toEqual(OPEN);
    expect(pushed()).toEqual({});

    // a policy does nothing until it is put on someone
    const wide = await createPolicy(org.base, "GPT family", [GPT_4O, MINI]);
    const narrow = await createPolicy(org.base, "Mini and Claude", [
      MINI,
      CLAUDE,
    ]);
    const openaiOnly = await createPolicy(org.base, "OpenAI", null, ["openai"]);
    expect(pushed()).toEqual({});

    // the workspace default: every key in it, by the names its providers give the models
    const family = under({ openai: ["gpt-4o", "gpt-4o-mini"] });
    await call("POST", `${org.base}/${wide}/assignments`, {
      json: { type: "workspace" },
    });
    expect(pushed()).toEqual({
      [mine.virtualKeyId]: family,
      [admins.virtualKeyId]: family,
      [nobodys.virtualKeyId]: family,
    });

    // a member: only the keys they made here, the default and theirs intersected
    await call("POST", `${org.base}/${narrow}/assignments`, {
      json: { type: "member", userId: "user_member" },
    });
    const mini = under({ openai: ["gpt-4o-mini"] });
    expect(pushed()).toEqual({ [mine.virtualKeyId]: mini });

    // a key: that key alone; lists that share nothing leave it nothing, never everything
    await call("POST", `${org.base}/${narrow}/assignments`, {
      json: { type: "key", keyId: nobodys.id },
    });
    expect(pushed()).toEqual({ [nobodys.virtualKeyId]: mini });
    const claude = await createPolicy(org.base, "Claude", [CLAUDE]);
    await call("POST", `${org.base}/${claude}/assignments`, {
      json: { type: "key", keyId: admins.id },
    });
    expect(pushed()).toEqual({ [admins.virtualKeyId]: under({}) });
    // a subject holds one policy: a second one replaces the first
    await call("POST", `${org.base}/${openaiOnly}/assignments`, {
      json: { type: "key", keyId: admins.id },
    });
    expect(pushed()).toEqual({
      [admins.virtualKeyId]: under({ openai: ["gpt-4o", "gpt-4o-mini"] }, [
        "anthropic",
        "azure",
      ]),
    });
    expect(
      await sql`select 1 from access_policy_assignment where key_id = ${admins.id}`,
    ).toHaveLength(1);

    // a new key starts under the policies of its workspace and its maker
    const fresh = await createKey(org.id, org.workspaceId, "user_member");
    expect(gateway.state.keys.get(fresh.virtualKeyId)?.access).toEqual(mini);
    expect(pushed()).toEqual({});

    // an edit reaches the keys of everyone the policy is on
    await call("PATCH", `${org.base}/${narrow}`, {
      json: {
        name: "Mini and Claude",
        allowedModels: [GPT_4O, CLAUDE],
        allowedProviders: null,
      },
    });
    const gpt4o = under({ openai: ["gpt-4o"] });
    expect(pushed()).toEqual({
      [mine.virtualKeyId]: gpt4o,
      [fresh.virtualKeyId]: gpt4o,
      [nobodys.virtualKeyId]: gpt4o,
    });

    // taken off a subject, and deleted: the keys it was on fall back to what is left
    await call("POST", `${org.base}/${narrow}/assignments/remove`, {
      json: { type: "key", keyId: nobodys.id },
    });
    expect(pushed()).toEqual({ [nobodys.virtualKeyId]: family });
    await call("DELETE", `${org.base}/${narrow}`);
    expect(pushed()).toEqual({
      [mine.virtualKeyId]: family,
      [fresh.virtualKeyId]: family,
    });
    await call("DELETE", `${org.base}/${wide}`);
    expect(pushed()).toEqual({
      [mine.virtualKeyId]: OPEN,
      [fresh.virtualKeyId]: OPEN,
      [nobodys.virtualKeyId]: OPEN,
      // its own policy stays
      [admins.virtualKeyId]: under(null, ["anthropic", "azure"]),
    });
    // the key in another workspace was never written
    expect(gateway.state.access.map(([id]) => id)).not.toContain(
      elsewhere.virtualKeyId,
    );
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
    });
  });

  it("composes with the data policy: its provider keys, narrowed to the policy's models", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const other = await createKey(
      org.id,
      org.defaultWorkspaceId,
      "user_member",
    );
    const policyId = await createPolicy(org.base, "GPT and Claude", [
      GPT_4O,
      CLAUDE,
    ]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    expect(pushed()).toEqual({
      [key.virtualKeyId]: under({ anthropic: ["claude"], openai: ["gpt-4o"] }),
    });

    const { setDataPolicy } = await import("../../data-policy/policy");
    await setDataPolicy(
      {
        organizationId: org.id,
        userId: "user_owner",
        requireZeroRetention: false,
        forbidTraining: false,
        allowedRegions: null,
        allowedProviders: ["openai", "azure"],
      },
      gateway.client,
    );
    // every key of the organization: the data policy's keys, and under the access policy its models
    expect(pushed()).toEqual({
      [key.virtualKeyId]: only(
        ["azure", ["k_azure"], []],
        ["openai", ["k_openai"], ["gpt-4o"]],
      ),
      [other.virtualKeyId]: only(
        ["azure", ["k_azure"]],
        ["openai", ["k_openai"]],
      ),
    });
    // and what a policy can still choose from is what the data policy leaves
    const preview = await call("POST", `${org.base}/preview`, {
      json: { allowedModels: null, allowedProviders: null },
    });
    expect(preview.body).toEqual({
      models: [
        { id: GPT_4O, name: "gpt-4o" },
        { id: "azure/gpt-4o-eu", name: "gpt-4o-eu" },
        { id: MINI, name: "gpt-4o-mini" },
      ],
      providers: [
        { id: "azure", name: "azure" },
        { id: "openai", name: "openai" },
      ],
    });
    expect(
      (
        await call("POST", `${org.base}/preview`, {
          json: {
            allowedModels: [GPT_4O, CLAUDE],
            allowedProviders: ["openai"],
          },
        })
      ).body,
    ).toEqual({
      models: [{ id: GPT_4O, name: "gpt-4o" }],
      providers: [{ id: "openai", name: "openai" }],
    });
  });

  it("saves a change the gateway did not take, answers 503, and the job finishes it", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only GPT", [GPT_4O]);
    gateway.state.failAccess = true;
    expect(
      (
        await call("POST", `${org.base}/${policyId}/assignments`, {
          json: { type: "workspace" },
        })
      ).status,
    ).toBe(503);
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: false,
      policies: [{ assignments: [{ memberUserId: null, keyId: null }] }],
    });

    const { applyPendingAccess } = await import("../sync");
    expect(await applyPendingAccess(gateway.client)).toEqual({
      applied: 0,
      failed: [org.workspaceId],
    });
    gateway.state.failAccess = false;
    expect(await applyPendingAccess(gateway.client)).toEqual({
      applied: 1,
      failed: [],
    });
    expect(pushed()).toEqual({
      [key.virtualKeyId]: under({ openai: ["gpt-4o"] }),
    });
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
    });
    expect(await applyPendingAccess(gateway.client)).toEqual({
      applied: 0,
      failed: [],
    });
  });

  it("follows a member out of the workspace, a member out of the organization, and a key to another workspace", async () => {
    const org = await createOrganization();
    const mine = await createKey(org.id, org.workspaceId, "user_member");
    const admins = await createKey(org.id, org.workspaceId, "user_admin");
    const family = await createPolicy(org.base, "GPT family", [GPT_4O, MINI]);
    const mini = await createPolicy(org.base, "Mini", [MINI]);
    await call("POST", `${org.base}/${family}/assignments`, {
      json: { type: "workspace" },
    });
    for (const userId of ["user_member", "user_admin"]) {
      await call("POST", `${org.base}/${mini}/assignments`, {
        json: { type: "member", userId },
      });
    }
    await call("POST", `${org.base}/${mini}/assignments`, {
      json: { type: "key", keyId: mine.id },
    });
    pushed();
    const defaultOnly = under({ openai: ["gpt-4o", "gpt-4o-mini"] });

    // taken out of the workspace: the policy on them goes, and their keys here follow the default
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
    expect(pushed()).toEqual({ [admins.virtualKeyId]: defaultOnly });

    // moved to a workspace with no policy: its own stays behind, and it is open there
    await workspaces.moveKeyToWorkspace(
      {
        organizationId: org.id,
        keyId: mine.id,
        workspaceId: org.defaultWorkspaceId,
        viewer: owner,
      },
      gateway.client,
    );
    expect(pushed()).toEqual({ [mine.virtualKeyId]: OPEN });
    // and back: under the default and its maker's again, its own gone for good
    await workspaces.moveKeyToWorkspace(
      {
        organizationId: org.id,
        keyId: mine.id,
        workspaceId: org.workspaceId,
        viewer: owner,
      },
      gateway.client,
    );
    expect(pushed()).toEqual({
      [mine.virtualKeyId]: under({ openai: ["gpt-4o-mini"] }),
    });
    expect(
      await sql`select 1 from access_policy_assignment where key_id = ${mine.id}`,
    ).toHaveLength(0);

    // the member leaves the organization: the policy on them goes with their membership, and
    // their key, disabled, follows only the default from then on
    await sql`delete from member where organization_id = ${org.id} and user_id = 'user_member'`;
    expect(
      await sql`select 1 from access_policy_assignment where workspace_id = ${org.workspaceId} and member_user_id = 'user_member'`,
    ).toHaveLength(0);
    const { disableKeysOfLeavers } = await import("../../keys/leavers");
    expect(await disableKeysOfLeavers(gateway.client)).toEqual({
      disabled: 1,
      failed: 0,
    });
    expect(pushed()).toEqual({ [mine.virtualKeyId]: defaultOnly });
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
    });
  });

  it("reaches the keys again when a provider's model becomes an endpoint of an allowed model", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only GPT", [GPT_4O]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    expect(pushed()).toEqual({
      [key.virtualKeyId]: under({ openai: ["gpt-4o"] }),
    });

    // staff make azure's deployment an endpoint of openai/gpt-4o (SPEC C10)
    const { attachCatalogEndpoint } = await import("../../catalog/models");
    await attachCatalogEndpoint({
      modelId: GPT_4O,
      provider: "azure",
      providerModel: "gpt-4o-eu",
      staffId: "staff_1",
    });
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: false,
    });
    const { applyPendingAccess } = await import("../sync");
    expect((await applyPendingAccess(gateway.client)).failed).toEqual([]);
    expect(pushed()[key.virtualKeyId]).toEqual(
      under({ azure: ["gpt-4o-eu"], openai: ["gpt-4o"] }),
    );
  });

  it("tells staff, in the answer to a detach, how many workspaces the gateway did not take", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only GPT", [GPT_4O]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    const { Hono } = await import("hono");
    const { catalogModelsAdminRouter } =
      await import("../../catalog/admin-router");
    const detach = async () => {
      const response = await new Hono<{ Variables: { user: { id: string } } }>()
        .use(async (c, next) => {
          c.set("user", { id: "staff_1" });
          await next();
        })
        .route("/", catalogModelsAdminRouter)
        .request("/endpoints/detach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "azure",
            providerModel: "gpt-4o-eu",
          }),
        });
      return {
        status: response.status,
        body: (await response.json()) as { unappliedAccessPolicies: number },
      };
    };
    const attach = async () =>
      (await import("../../catalog/models")).attachCatalogEndpoint({
        modelId: GPT_4O,
        provider: "azure",
        providerModel: "gpt-4o-eu",
        staffId: "staff_1",
      });

    // the gateway refuses the write: staff's change stands, and the answer says what is left
    gateway.state.failAccess = true;
    const failed = await detach();
    expect(failed.status).toBe(200);
    expect(failed.body.unappliedAccessPolicies).toBeGreaterThan(0);
    // the same change with the gateway up: nothing left, and the key no longer names the endpoint
    gateway.state.failAccess = false;
    await attach();
    pushed();
    expect((await detach()).body.unappliedAccessPolicies).toBe(0);
    expect(pushed()[key.virtualKeyId]).toEqual(under({ openai: ["gpt-4o"] }));
    // as the other tests found the catalog
    await attach();
  });

  it("pushes one at a time per organization: a key made during a change is reached, and an older answer never lands on a newer one", async () => {
    const org = await createOrganization();
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    const narrowed = under({ openai: ["gpt-4o-mini"] });

    // a key is being made (the gateway has not answered yet) while the policy is put on its workspace
    const creation = gate();
    gateway.state.createKeyGate = creation.promise;
    const making = createKey(org.id, org.workspaceId, "user_member");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const assigning = call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    creation.resolve();
    const [made, assigned] = await Promise.all([making, assigning]);
    expect(assigned.status).toBe(200);
    // made open a moment too early, then narrowed by the push that waited for it
    expect(gateway.state.keys.get(made.virtualKeyId)?.access).toEqual(OPEN);
    expect(pushed()).toEqual({ [made.virtualKeyId]: narrowed });

    // a push that computed "open" is still writing when the policy comes back and is pushed
    await call("POST", `${org.base}/${policyId}/assignments/remove`, {
      json: { type: "workspace" },
    });
    pushed();
    const { pushAccessToKeys } = await import("../../data-policy/policy");
    const write = gate();
    gateway.state.accessGates.push(write.promise);
    const older = pushAccessToKeys(org.id, undefined, gateway.client);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await sql`insert into access_policy_assignment (workspace_id, policy_id, assigned_by) values (${org.workspaceId}, ${policyId}, 'user_owner')`;
    const newer = pushAccessToKeys(org.id, undefined, gateway.client);
    await new Promise((resolve) => setTimeout(resolve, 300));
    write.resolve();
    await Promise.all([older, newer]);
    // in order, and the later state is what the key is left with
    expect(gateway.state.access.map(([, access]) => access)).toEqual([
      OPEN,
      narrowed,
    ]);
  });

  it("finishes more pushes at once than the database pool has connections", async () => {
    // each push holds its organization's lock while it reads and writes; the pool has ten
    const orgs = [];
    for (let i = 0; i < 15; i++) {
      const org = await createOrganization();
      const key = await createKey(org.id, org.workspaceId, "user_member");
      await sql`insert into access_policy (id, workspace_id, name, allowed_models, created_by, updated_by)
        values (${`p_${org.id}`}, ${org.workspaceId}, 'Only mini', ${[MINI]}, 'user_owner', 'user_owner')`;
      await sql`insert into access_policy_assignment (workspace_id, policy_id, assigned_by)
        values (${org.workspaceId}, ${`p_${org.id}`}, 'user_owner')`;
      orgs.push({ ...org, key });
    }
    pushed();
    // every write waits, so every push is still holding its lock when the others ask for theirs
    const held = gate();
    gateway.state.accessGates.push(...orgs.map(() => held.promise));
    const { pushAccessToKeys } = await import("../../data-policy/policy");
    const pushes = orgs.map((org) =>
      pushAccessToKeys(org.id, undefined, gateway.client),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    held.resolve();
    await Promise.all(pushes);
    const narrowed = under({ openai: ["gpt-4o-mini"] });
    expect(pushed()).toEqual(
      Object.fromEntries(orgs.map((org) => [org.key.virtualKeyId, narrowed])),
    );
  }, 30_000);

  it("pushes again a data policy whose terms changed while it was being pushed", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const dataPolicy = await import("../../data-policy/policy");
    const { markPoliciesUnapplied } = await import("../../data-policy/pending");
    await dataPolicy.setDataPolicy(
      {
        organizationId: org.id,
        userId: "user_owner",
        requireZeroRetention: false,
        forbidTraining: false,
        allowedRegions: null,
        allowedProviders: ["openai"],
      },
      gateway.client,
    );
    const isApplied = async () => {
      const [row] = await sql<
        { applied: boolean }[]
      >`select applied_version = version as applied from organization_data_policy where organization_id = ${org.id}`;
      return row?.applied;
    };
    expect(await isApplied()).toBe(true);

    // this organization alone waits for the job, which starts pushing it; an endpoint's terms
    // change while it writes
    await dataPolicy.applyPendingPolicies(gateway.client);
    await sql`update organization_data_policy set applied_version = version - 1 where organization_id = ${org.id}`;
    pushed();
    const writing = gate();
    gateway.state.accessGates.push(writing.promise);
    const first = dataPolicy.applyPendingPolicies(gateway.client);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await markPoliciesUnapplied();
    writing.resolve();
    expect((await first).failed).toEqual([]);
    // what was written may be from before the second change: not recorded as applied
    expect(await isApplied()).toBe(false);
    pushed();
    expect(
      (await dataPolicy.applyPendingPolicies(gateway.client)).failed,
    ).toEqual([]);
    expect(Object.keys(pushed())).toContain(key.virtualKeyId);
    expect(await isApplied()).toBe(true);
  });

  it("only marks when a provider is added, and the job then writes each key once", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    const dataPolicy = await import("../../data-policy/policy");
    await dataPolicy.setDataPolicy(
      {
        organizationId: org.id,
        userId: "user_owner",
        requireZeroRetention: false,
        forbidTraining: false,
        allowedRegions: null,
        allowedProviders: ["openai"],
      },
      gateway.client,
    );
    pushed();

    const { createProviderAccount } = await import("../../providers");
    await createProviderAccount({ name: "newcomer" }, gateway.client);
    // nothing is written in staff's request
    expect(gateway.state.access).toEqual([]);
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: false,
    });
    // the job, as /api/internal/data-policy runs it: data policies, then access policies
    const { applyPendingAccess } = await import("../sync");
    await dataPolicy.applyPendingPolicies(gateway.client);
    await applyPendingAccess(gateway.client);
    expect(
      gateway.state.access.filter(([id]) => id === key.virtualKeyId),
    ).toHaveLength(1);
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
    });
  });

  it("answers 503 to a key move the gateway did not take, keeps the move, and the job finishes it", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.defaultWorkspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    pushed();

    // into the workspace that allows less, with the gateway refusing the write
    gateway.state.failAccess = true;
    const { Hono } = await import("hono");
    const { HttpException } = await import("@workspace/shared/utils");
    const { workspacesRouter } = await import("../../workspaces/router");
    const moved = await new Hono()
      .route("/api/workspaces", workspacesRouter)
      .onError((error) =>
        Response.json(
          {},
          { status: error instanceof HttpException ? error.status : 500 },
        ),
      )
      .request(`/api/workspaces/${org.id}/keys/${key.id}/move`, {
        method: "POST",
        headers: {
          "x-test-role": "owner",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workspaceId: org.workspaceId }),
      });
    expect(moved.status).toBe(503);
    expect(
      await sql`select 1 from api_key where id = ${key.id} and workspace_id = ${org.workspaceId}`,
    ).toHaveLength(1);
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: false,
    });

    gateway.state.failAccess = false;
    const { applyPendingAccess } = await import("../sync");
    expect((await applyPendingAccess(gateway.client)).failed).toEqual([]);
    expect(pushed()[key.virtualKeyId]).toEqual(
      under({ openai: ["gpt-4o-mini"] }),
    );
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: true,
    });
  });

  it("pushes again when a provider is added, and when a disabled key is enabled", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Two providers", null, [
      "openai",
      "azure",
    ]);
    // azure serves a model in the catalog, but the gateway has no account of it yet
    gateway.state.providerKeys = gateway.state.providerKeys.filter(
      (providerKey) => providerKey.provider !== "azure",
    );
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "member", userId: "user_member" },
    });
    const withoutAzure: VirtualKeyAccess = {
      allowAll: false,
      providers: [
        { provider: "anthropic", keyIds: ["*"], isExcluded: true },
        { provider: "openai", keyIds: ["*"] },
      ],
    };
    expect(pushed()).toEqual({ [key.virtualKeyId]: withoutAzure });

    // staff add the provider: every workspace with policies is marked, and the push reaches the key
    const { createProviderAccount } = await import("../../providers");
    await createProviderAccount({ name: "azure" }, gateway.client);
    expect((await call("GET", org.base)).body).toMatchObject({
      isApplied: false,
    });
    const { applyPendingAccess } = await import("../sync");
    expect((await applyPendingAccess(gateway.client)).failed).toEqual([]);
    expect(pushed()[key.virtualKeyId]).toEqual(under(null, ["anthropic"]));

    // disabled, then its maker leaves: the job has nothing to stop, so nothing is pushed
    await keys.updateKey(org.id, key.id, { disabled: true }, gateway.client);
    await sql`delete from member where organization_id = ${org.id} and user_id = 'user_member'`;
    const { disableKeysOfLeavers } = await import("../../keys/leavers");
    await disableKeysOfLeavers(gateway.client);
    expect(pushed()).toEqual({});
    // enabled again by an admin: it gets what it may reach now, without the leaver's policy
    await keys.updateKey(org.id, key.id, { disabled: false }, gateway.client);
    expect(pushed()).toEqual({ [key.virtualKeyId]: OPEN });
  });

  it("keeps the history of an assignment that went with its member or its key", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_admin");
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    for (const json of [
      { type: "member", userId: "user_member" },
      { type: "key", keyId: key.id },
    ]) {
      await call("POST", `${org.base}/${policyId}/assignments`, { json });
    }
    await sql`delete from member where organization_id = ${org.id} and user_id = 'user_member'`;
    await keys.deleteKey(org.id, key.id, gateway.client);
    expect(
      await sql`select kind, before, changed_by from access_policy_change
                 where policy_id = ${policyId} and kind = 'unassigned' order by id`,
    ).toEqual([
      {
        kind: "unassigned",
        before: { memberUserId: "user_member", keyId: null },
        changed_by: null,
      },
      {
        kind: "unassigned",
        before: { memberUserId: null, keyId: key.id },
        changed_by: null,
      },
    ]);
    // a workspace that goes takes its policies without a word: its own history says it went
    await sql`delete from workspace where id = ${org.workspaceId}`;
    expect(
      await sql`select 1 from access_policy_change where policy_id = ${policyId} and kind = 'unassigned'`,
    ).toHaveLength(2);
  });

  it("is in the plan: without it nothing is made, changed or assigned, what is assigned stays enforced and can be taken off", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    pushed();

    // the account moves to a plan without guardrails
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${org.id}`;
    const notInPlan = {
      status: 403,
      body: { code: "organization:plans.error.notInPlan.guardrails" },
    };
    const fields = {
      name: "Wider",
      allowedModels: null,
      allowedProviders: null,
    };
    expect(await call("POST", org.base, { json: fields })).toEqual(notInPlan);
    expect(
      await call("PATCH", `${org.base}/${policyId}`, { json: fields }),
    ).toEqual(notInPlan);
    expect(
      await call("POST", `${org.base}/${policyId}/assignments`, {
        json: { type: "member", userId: "user_member" },
      }),
    ).toEqual(notInPlan);

    // a downgrade loosens nothing: the list is still read, a new key is made under it, and a
    // push writes it again
    expect((await call("GET", org.base)).status).toBe(200);
    const narrowed = under({ openai: ["gpt-4o-mini"] });
    const fresh = await createKey(org.id, org.workspaceId, "user_member");
    expect(gateway.state.keys.get(fresh.virtualKeyId)?.access).toEqual(
      narrowed,
    );
    const { pushAccessToKeys } = await import("../../data-policy/policy");
    await pushAccessToKeys(org.id, undefined, gateway.client);
    expect(pushed()).toEqual({
      [key.virtualKeyId]: narrowed,
      [fresh.virtualKeyId]: narrowed,
    });

    // taking a policy off, and deleting it, always work
    expect(
      (
        await call("POST", `${org.base}/${policyId}/assignments/remove`, {
          json: { type: "workspace" },
        })
      ).status,
    ).toBe(200);
    expect((await call("DELETE", `${org.base}/${policyId}`)).status).toBe(200);
    expect(pushed()).toEqual({
      [key.virtualKeyId]: OPEN,
      [fresh.virtualKeyId]: OPEN,
    });
  });

  it("is taken off every key by the steps the down script names", async () => {
    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    pushed();
    await sql`delete from access_policy_assignment where workspace_id = ${org.workspaceId}`;
    await sql`update access_policy_sync set version = version + 1 where workspace_id = ${org.workspaceId}`;
    const { applyPendingAccess } = await import("../sync");
    expect((await applyPendingAccess(gateway.client)).failed).toEqual([]);
    expect(pushed()).toEqual({ [key.virtualKeyId]: OPEN });
  });

  it("lists on GET /api/v1/models only what the key may use", async () => {
    const org = await createOrganization();
    const free = await createKey(org.id, org.defaultWorkspaceId, "user_member");
    const held = await createKey(org.id, org.workspaceId, "user_member");
    const { v1Router } = await import("../../v1/router");
    const listed = async (secret?: string) => {
      const response = await v1Router.request("/models", {
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
      });
      const body = (await response.json()) as { data: { id: string }[] };
      return body.data.map((model) => model.id).sort();
    };
    const everything = await listed();
    expect(everything).toEqual(expect.arrayContaining([CLAUDE, GPT_4O, MINI]));
    expect(await listed(held.secret)).toEqual(everything);

    const family = await createPolicy(org.base, "GPT family", [GPT_4O, MINI]);
    const openai = await createPolicy(
      org.base,
      "OpenAI mini",
      [MINI, CLAUDE],
      ["openai"],
    );
    await call("POST", `${org.base}/${family}/assignments`, {
      json: { type: "workspace" },
    });
    expect(await listed(held.secret)).toEqual([GPT_4O, MINI]);
    await call("POST", `${org.base}/${openai}/assignments`, {
      json: { type: "key", keyId: held.id },
    });
    expect(await listed(held.secret)).toEqual([MINI]);
    // a key in another workspace, and a caller with no key, see the whole catalog as before
    expect(await listed(free.secret)).toEqual(everything);
    expect(await listed()).toEqual(everything);

    // policies that share nothing list nothing
    const claude = await createPolicy(org.base, "Claude", [CLAUDE]);
    await call("POST", `${org.base}/${claude}/assignments`, {
      json: { type: "member", userId: "user_member" },
    });
    expect(await listed(held.secret)).toEqual([]);
  });
  it("lists the speech and video models, with a key, only when the key may use them", async () => {
    // a speech model priced by the character and a video model with its options, both openai's
    await sql`insert into catalog_model (id, name, status, output_modalities) values
      ('openai/tts-c', 'tts-c', 'published', ${["audio"]}), ('openai/vid-x', 'vid-x', 'published', ${["video"]})`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model, video_durations, video_sizes) values
      ('openai/tts-c', 'openai', 'tts-c', null, null), ('openai/vid-x', 'openai', 'vid-x', ${[4]}, ${["1280x720"]})`;
    await sql`insert into model_price (provider, model, effective_from, other_rates, source, created_by) values
      ('openai', 'tts-c', now() - interval '1 minute', ${sql.json({ input_cost_per_character: "0.000015" })}, 'manual', 'staff_1'),
      ('openai', 'vid-x', now() - interval '1 minute', ${sql.json({ output_cost_per_video_per_second: "0.1" })}, 'manual', 'staff_1')`;
    gateway.state.models.push(
      { provider: "openai", name: "tts-c", accessible_by_keys: ["k_openai"] },
      { provider: "openai", name: "vid-x", accessible_by_keys: ["k_openai"] },
    );
    (await import("../../v1/audio-models")).clearAudioModelCache();

    const org = await createOrganization();
    const key = await createKey(org.id, org.workspaceId, "user_member");
    const { v1Router } = await import("../../v1/router");
    const listed = async (path: string, secret?: string) => {
      const response = await v1Router.request(path, {
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
      });
      const body = (await response.json()) as { data?: { id: string }[] };
      return { status: response.status, ids: body.data?.map((m) => m.id) };
    };
    const speech = "/audio/speech/models";
    const videos = "/videos/models";
    for (const secret of [undefined, key.secret]) {
      expect((await listed(speech, secret)).ids).toEqual(["openai/tts-c"]);
      expect((await listed(videos, secret)).ids).toEqual(["openai/vid-x"]);
    }

    // a policy that names neither: the key sees none of them, the public lists stay whole
    const policyId = await createPolicy(org.base, "Only mini", [MINI]);
    await call("POST", `${org.base}/${policyId}/assignments`, {
      json: { type: "workspace" },
    });
    expect((await listed(speech, key.secret)).ids).toEqual([]);
    expect((await listed(videos, key.secret)).ids).toEqual([]);
    expect((await listed(speech)).ids).toEqual(["openai/tts-c"]);
    expect((await listed(videos)).ids).toEqual(["openai/vid-x"]);
    // the policy names the video model: that list has it again, the other still nothing
    await call("PATCH", `${org.base}/${policyId}`, {
      json: {
        name: "Mini and video",
        allowedModels: [MINI, "openai/vid-x"],
        allowedProviders: null,
      },
    });
    expect((await listed(videos, key.secret)).ids).toEqual(["openai/vid-x"]);
    expect((await listed(speech, key.secret)).ids).toEqual([]);
    // a key that is not valid is refused, not shown the public list
    expect((await listed(videos, "sk-bf-not-a-real-key")).status).toBe(401);
    expect((await listed(speech, "sk-bf-not-a-real-key")).status).toBe(401);
  });
});
