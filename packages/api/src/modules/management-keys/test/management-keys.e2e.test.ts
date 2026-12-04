import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import type postgres from "postgres";

/**
 * Management keys end to end (KEYS-07, ORG-10; docs/platform/plans/management-keys.md): a key made
 * in the dashboard manages the organization's API keys through /api/v1/keys, as OpenRouter's, and
 * the keys it makes call models through the built gateway with the credits plugin on the real
 * ledger. Needs DATABASE_URL and GATEWAY_E2E_BINARY; skips without them.
 */
const adminUrl = process.env.DATABASE_URL;

// the public router's other routes reach the auth server, which these tests never call
vi.mock("@workspace/auth/server", () => ({ auth: { api: {} } }));
const binary = process.env.GATEWAY_E2E_BINARY;

const ADMIN_USER = "control-plane";
const ADMIN_PASSWORD = "e2e-gateway-admin-password";
const SAR = 1_000_000;
const ORG = "org_mk";

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        done(typeof address === "object" && address ? address.port : 0),
      );
    });
  });

interface ApiKeyBody {
  hash: string;
  name: string;
  label: string;
  disabled: boolean;
  limit: number | null;
  limit_reset: string | null;
  currency: string;
  creator_user_id: string | null;
  workspace_id: string;
  expires_at: string | null;
}

const errorOf = async (response: Response, status: number) => {
  const text = await response.text();
  expect({ status: response.status, body: text }).toMatchObject({ status });
  return (
    JSON.parse(text) as {
      error: { message: string; metadata?: { reason?: string } };
    }
  ).error;
};

describe.skipIf(!adminUrl || !binary)(
  "management keys through the real gateway",
  () => {
    let database: TestDatabase;
    let sql: postgres.Sql;
    let provider: Server;
    let gatewayProcess: ChildProcess;
    let gatewayUrl = "";
    let managementKeys: typeof import("../management-keys");
    let v1: (typeof import("../../v1/router"))["v1Router"];
    let ledger: typeof import("../../credits/ledger");
    let policy: typeof import("../../data-policy/policy");

    const chat = (key: string) =>
      fetch(`${gatewayUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "openai/gpt-4o-mini",
          messages: [{ role: "user", content: "hi" }],
        }),
      });

    /** /api/v1/keys as a caller sends it. */
    const api = (
      key: string,
      path: string,
      init: { method?: string; body?: unknown } = {},
    ) =>
      v1.request(`/keys${path}`, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });

    const settled = async () => {
      for (let i = 0; i < 100; i++) {
        if ((await ledger.getBalance(ORG)).held === 0) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("a hold was never settled");
    };

    const makeManagementKey = async (
      access: "read_write" | "read_only" = "read_write",
      workspaceId?: string,
    ) =>
      (
        await managementKeys.createManagementKey({
          organizationId: ORG,
          userId: "u_owner",
          name: `mk ${access} ${workspaceId ?? "org"}`,
          access,
          expiry: "never",
          workspaceId,
        })
      ).key;

    const created = async (response: Response) => {
      const text = await response.text();
      expect({ status: response.status, body: text }).toMatchObject({
        status: 201,
      });
      return JSON.parse(text) as { data: ApiKeyBody; key: string };
    };

    beforeAll(async () => {
      const { createTestDatabase, liftPlanRateLimits, publishCatalogModel } =
        await import("@workspace/db/testing");
      database = await createTestDatabase(adminUrl ?? "");
      await liftPlanRateLimits(database.url);
      await publishCatalogModel(database.url, "openai", "gpt-4o-mini");
      sql = (await import("postgres")).default(database.url, { max: 2 });

      provider = createServer((req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (!req.url?.endsWith("/chat/completions")) {
          res.end(
            JSON.stringify({
              object: "list",
              data: [{ id: "gpt-4o-mini", object: "model" }],
            }),
          );
          return;
        }
        req.resume();
        res.end(
          JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 1,
            model: "gpt-4o-mini",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "hello" },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 500,
              total_tokens: 1500,
            },
          }),
        );
      });
      await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
      const providerAddress = provider.address();
      const providerPort =
        typeof providerAddress === "object" && providerAddress
          ? providerAddress.port
          : 0;

      const ledgerUrl = new URL(database.url);
      ledgerUrl.searchParams.set("options", "-c role=gateway_ledger");
      const pricing = resolve(
        __dirname,
        "../../../../../../apps/gateway/examples/configs/withlocalpricingfiles",
      );
      const appDir = mkdtempSync(join(tmpdir(), "management-keys-e2e-"));
      writeFileSync(
        join(appDir, "config.json"),
        JSON.stringify({
          client: { enforce_auth_on_inference: true },
          auth_config: {
            admin_username: ADMIN_USER,
            admin_password: ADMIN_PASSWORD,
            is_enabled: true,
          },
          providers: {
            openai: {
              keys: [
                {
                  name: "mock",
                  value: "sk-mock-upstream",
                  models: ["*"],
                  weight: 1,
                },
              ],
              network_config: {
                base_url: `http://127.0.0.1:${providerPort}`,
                allow_private_network: true,
                max_retries: 0,
              },
            },
          },
          plugins: [
            {
              name: "credits",
              enabled: true,
              config: { database_url: ledgerUrl.toString() },
            },
          ],
          framework: {
            pricing: {
              pricing_url: `file://${join(pricing, "pricing.json")}`,
              model_parameters_url: `file://${join(pricing, "model-parameters.json")}`,
            },
          },
        }),
      );
      const port = await freePort();
      gatewayUrl = `http://127.0.0.1:${port}`;
      gatewayProcess = spawn(
        binary ?? "",
        [
          "-allow-sqlite",
          "-app-dir",
          appDir,
          "-port",
          String(port),
          "-host",
          "127.0.0.1",
        ],
        { stdio: "ignore" },
      );
      for (let i = 0; i < 300; i++) {
        const ok = await fetch(`${gatewayUrl}/health`).then(
          (r) => r.ok,
          () => false,
        );
        if (ok) break;
        await new Promise((r) => setTimeout(r, 300));
      }

      process.env.DATABASE_URL = database.url;
      process.env.GATEWAY_URL = gatewayUrl;
      process.env.GATEWAY_ADMIN_USERNAME = ADMIN_USER;
      process.env.GATEWAY_ADMIN_PASSWORD = ADMIN_PASSWORD;
      process.env.SKIP_ENV_VALIDATION = "1";
      managementKeys = await import("../management-keys");
      ({ v1Router: v1 } = await import("../../v1/router"));
      ledger = await import("../../credits/ledger");
      policy = await import("../../data-policy/policy");

      // an organization on Standard (management keys are in it), an owner, an admin and a member
      await sql`insert into organization (id, name, slug, created_at) values (${ORG}, 'MK', 'mk', now())`;
      await sql`update account_plan set plan_id = 'standard' where organization_id = ${ORG}`;
      for (const [id, role] of [
        ["u_owner", "owner"],
        ["u_admin", "admin"],
        ["u_member", "member"],
      ] as const) {
        await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
                  values (${id}, ${id}, ${`${id}@example.com`}, true, now(), now())`;
        await sql`insert into member (id, organization_id, user_id, role, created_at)
                  values (${`m_${id}`}, ${ORG}, ${id}, ${role}, now())`;
      }
      await ledger.applyEntry({
        organizationId: ORG,
        amount: SAR,
        kind: "adjustment",
        idempotencyKey: "mk-credit",
      });
    }, 120_000);

    afterAll(async () => {
      gatewayProcess?.kill();
      await new Promise<void>((done) => provider?.close(() => done()));
      const { db } = await import("@workspace/db/server");
      await db.$client.end();
      await sql.end();
      await database.drop();
    });

    it("only the owner and admins make management keys, and the value is never stored", async () => {
      await expect(
        managementKeys.createManagementKey({
          organizationId: ORG,
          userId: "u_member",
          name: "no",
          access: "read_write",
          expiry: "never",
        }),
      ).rejects.toMatchObject({ status: 403 });
      const value = await makeManagementKey();
      expect(value.startsWith("sk-mgmt-")).toBe(true);
      const rows = await sql`select value_hash, prefix from management_key`;
      expect(JSON.stringify(rows)).not.toContain(value);
    });

    it("a key it makes without naming a member is the maker's, as OpenRouter's", async () => {
      const mk = await makeManagementKey();
      const { data } = await created(
        await api(mk, "", { method: "POST", body: { name: "maker's" } }),
      );
      expect(data.creator_user_id).toBe("u_owner");
      const [row] = await sql<
        {
          created_by: string | null;
          created_by_management_key_id: string | null;
        }[]
      >`
        select created_by, created_by_management_key_id from api_key where id = ${data.hash}`;
      expect(row?.created_by).toBe("u_owner");
      expect(row?.created_by_management_key_id).toBeTruthy();
    });

    it("a key it makes with creator_user_id null is the organization's: it calls a model, charges the organization and no member, and outlives a member leaving", async () => {
      const mk = await makeManagementKey();
      const { data, key } = await created(
        await api(mk, "", {
          method: "POST",
          body: {
            name: "org key",
            limit: 2,
            limit_reset: "monthly",
            creator_user_id: null,
          },
        }),
      );
      expect(data).toMatchObject({
        name: "org key",
        creator_user_id: null,
        limit: 2,
        limit_reset: "monthly",
        currency: "SAR",
        disabled: false,
      });
      const [row] = await sql<
        {
          created_by: string | null;
          created_by_management_key_id: string | null;
          limit_micro_sar: string;
        }[]
      >`
        select created_by, created_by_management_key_id, limit_micro_sar from api_key where id = ${data.hash}`;
      expect(row).toMatchObject({
        created_by: null,
        limit_micro_sar: String(2 * SAR),
      });
      expect(row?.created_by_management_key_id).toBeTruthy();

      const response = await chat(key);
      expect(response.status).toBe(200);
      await settled();
      const [entry] = await sql<{ member_user_id: string | null }[]>`
        select member_user_id from credit_ledger_entry where kind = 'usage' order by created_at desc limit 1`;
      expect(entry?.member_user_id).toBeNull();

      // a member leaving does not stop it
      await sql`delete from member where user_id = 'u_admin'`;
      const [after] = await sql<{ stop_requested_at: Date | null }[]>`
        select stop_requested_at from api_key where id = ${data.hash}`;
      expect(after?.stop_requested_at).toBeNull();
      await sql`insert into member (id, organization_id, user_id, role, created_at) values ('m_u_admin', ${ORG}, 'u_admin', 'admin', now())`;
    });

    it("a key it makes for a member is that member's: they must belong, and it stops when they leave", async () => {
      const mk = await makeManagementKey();
      await errorOf(
        await api(mk, "", {
          method: "POST",
          body: { name: "x", creator_user_id: "u_nobody" },
        }),
        409,
      );
      const { data } = await created(
        await api(mk, "", {
          method: "POST",
          body: { name: "member key", creator_user_id: "u_member" },
        }),
      );
      expect(data.creator_user_id).toBe("u_member");
      await sql`delete from member where user_id = 'u_member'`;
      const [after] = await sql<{ stop_requested_at: Date | null }[]>`
        select stop_requested_at from api_key where id = ${data.hash}`;
      expect(after?.stop_requested_at).not.toBeNull();
      await sql`insert into member (id, organization_id, user_id, role, created_at) values ('m_u_member', ${ORG}, 'u_member', 'member', now())`;
    });

    it("lists, gets, changes and deletes keys, the limit in SAR, the expiry and creator never changing", async () => {
      const mk = await makeManagementKey();
      const { data } = await created(
        await api(mk, "", { method: "POST", body: { name: "change me" } }),
      );
      const listed = (await (await api(mk, "")).json()) as {
        data: ApiKeyBody[];
      };
      expect(listed.data.map((key) => key.hash)).toContain(data.hash);
      const got = (await (await api(mk, `/${data.hash}`)).json()) as {
        data: ApiKeyBody;
      };
      expect(got.data.name).toBe("change me");

      const patched = await api(mk, `/${data.hash}`, {
        method: "PATCH",
        body: { name: "changed", limit: 1.5, disabled: true },
      });
      expect(patched.status).toBe(200);
      expect(
        ((await patched.json()) as { data: ApiKeyBody }).data,
      ).toMatchObject({
        name: "changed",
        limit: 1.5,
        disabled: true,
      });
      // unknown fields such as expires_at are not among the accepted ones: nothing to update
      await errorOf(
        await api(mk, `/${data.hash}`, {
          method: "PATCH",
          body: { expires_at: null },
        }),
        400,
      );
      // disabled keys are left out unless asked for
      const enabledOnly = (await (await api(mk, "")).json()) as {
        data: ApiKeyBody[];
      };
      expect(enabledOnly.data.map((key) => key.hash)).not.toContain(data.hash);
      const withDisabled = (await (
        await api(mk, "?include_disabled=true")
      ).json()) as { data: ApiKeyBody[] };
      expect(withDisabled.data.map((key) => key.hash)).toContain(data.hash);

      const deleted = await api(mk, `/${data.hash}`, { method: "DELETE" });
      expect(await deleted.json()).toEqual({ deleted: true });
      await errorOf(await api(mk, `/${data.hash}`), 404);
    });

    it("keeps the two kinds of key apart: neither works where the other does", async () => {
      const mk = await makeManagementKey();
      const { key } = await created(
        await api(mk, "", { method: "POST", body: { name: "apart" } }),
      );
      // an API key is not a management key
      const refused = await errorOf(await api(key, ""), 401);
      expect(refused.metadata?.reason).toBe("key_invalid");
      // a management key is not an API key: not for the key's own route, not for a model
      const asApiKey = await v1.request("/key", {
        headers: { Authorization: `Bearer ${mk}` },
      });
      expect(asApiKey.status).toBe(401);
      expect((await chat(mk)).status).toBe(401);
      // credits are the management key's to read, and not the API key's, as OpenRouter's
      const credits = (value: string) =>
        v1.request("/credits", {
          headers: { Authorization: `Bearer ${value}` },
        });
      expect((await credits(mk)).status).toBe(200);
      const refusedCredits = await errorOf(await credits(key), 403);
      expect(refusedCredits.metadata?.reason).toBe("management_key_required");
    });

    it("a read-only management key reads and nothing else", async () => {
      const mk = await makeManagementKey("read_only");
      expect((await api(mk, "")).status).toBe(200);
      const refused = await errorOf(
        await api(mk, "", { method: "POST", body: { name: "no" } }),
        403,
      );
      expect(refused.metadata?.reason).toBe("read_only");
    });

    it("a workspace-scoped management key reaches only its workspace", async () => {
      await sql`insert into workspace (id, organization_id, name, slug) values ('ws_b', ${ORG}, 'B', 'b')`;
      const orgWide = await makeManagementKey();
      const outside = await created(
        await api(orgWide, "", {
          method: "POST",
          body: { name: "in default" },
        }),
      );
      const scoped = await makeManagementKey("read_write", "ws_b");

      const inside = await created(
        await api(scoped, "", { method: "POST", body: { name: "in b" } }),
      );
      expect(inside.data.workspace_id).toBe("ws_b");
      const listed = (await (await api(scoped, "")).json()) as {
        data: ApiKeyBody[];
      };
      expect(listed.data.map((key) => key.workspace_id)).toEqual(["ws_b"]);
      await errorOf(await api(scoped, `/${outside.data.hash}`), 404);
      await errorOf(
        await api(scoped, `/${outside.data.hash}`, { method: "DELETE" }),
        404,
      );
      const [defaultWorkspace] = await sql<{ id: string }[]>`
        select id from workspace where organization_id = ${ORG} and is_default`;
      await errorOf(
        await api(scoped, "", {
          method: "POST",
          body: { name: "escape", workspace_id: defaultWorkspace?.id },
        }),
        404,
      );
    });

    it("refuses a disabled or expired management key, and works again once enabled", async () => {
      const value = await makeManagementKey();
      const [row] = await sql<{ id: string }[]>`
        select id from management_key order by created_at desc limit 1`;
      const id = row?.id ?? "";
      await managementKeys.setManagementKeyDisabled(ORG, "u_owner", id, true);
      expect((await errorOf(await api(value, ""), 401)).metadata?.reason).toBe(
        "key_disabled",
      );
      await managementKeys.setManagementKeyDisabled(ORG, "u_owner", id, false);
      expect((await api(value, "")).status).toBe(200);
      await sql`update management_key set expires_at = now() - interval '1 second' where id = ${id}`;
      expect((await errorOf(await api(value, ""), 401)).metadata?.reason).toBe(
        "key_expired",
      );
      // a member may not stop one
      await expect(
        managementKeys.setManagementKeyDisabled(ORG, "u_member", id, true),
      ).rejects.toMatchObject({ status: 403 });
    });

    it("a key it makes for a member is held by a budget policy on that member, through the gateway (C2)", async () => {
      const mk = await makeManagementKey();
      const { key } = await created(
        await api(mk, "", {
          method: "POST",
          body: { name: "budgeted", creator_user_id: "u_member" },
        }),
      );
      // a budget policy on the member in the key's workspace, as an admin assigns one
      await sql`insert into budget_policy (id, workspace_id, name, limit_micro_sar, reset_interval, created_by, updated_by)
                select 'bp_member', workspace_id, 'member cap', 1, 'daily', 'u_owner', 'u_owner'
                  from api_key where virtual_key_id = (select virtual_key_id from api_key where organization_id = ${ORG} and name = 'budgeted')`;
      await sql`insert into budget_policy_assignment (workspace_id, policy_id, member_user_id, assigned_by)
                select workspace_id, id, 'u_member', 'u_owner' from budget_policy where id = 'bp_member'`;
      const response = await chat(key);
      const text = await response.text();
      expect({ status: response.status, body: text }).toMatchObject({
        status: 403,
      });
      expect(JSON.parse(text)).toMatchObject({
        error: {
          metadata: { limit_source: "guardrail_budget", scope: "member" },
        },
      });
      await sql`delete from budget_policy where id = 'bp_member'`;
      expect((await chat(key)).status).toBe(200);
      await settled();
    });

    it("a key it makes takes the organization's data policy from its first request (ADR 0015)", async () => {
      const mk = await makeManagementKey();
      // in the Kingdom only: the one provider key here declares no terms, so nothing may serve
      await policy.setDataPolicy({
        organizationId: ORG,
        userId: "u_owner",
        requireZeroRetention: true,
        forbidTraining: true,
        allowedRegions: ["sa"],
        allowedProviders: null,
      });
      const { key } = await created(
        await api(mk, "", { method: "POST", body: { name: "under policy" } }),
      );
      expect((await chat(key)).status).not.toBe(200);
      await policy.setDataPolicy({
        organizationId: ORG,
        userId: "u_owner",
        requireZeroRetention: false,
        forbidTraining: false,
        allowedRegions: null,
        allowedProviders: null,
      });
      expect((await chat(key)).status).toBe(200);
      await settled();
    });

    it("keeps a workspace-scoped key to its workspace when changing keys, and a member's key where its member belongs", async () => {
      const orgWide = await makeManagementKey();
      const scoped = await makeManagementKey("read_write", "ws_b");
      const outside = await created(
        await api(orgWide, "", {
          method: "POST",
          body: { name: "default only" },
        }),
      );
      await errorOf(
        await api(scoped, `/${outside.data.hash}`, {
          method: "PATCH",
          body: { name: "taken" },
        }),
        404,
      );
      // u_member belongs to Default only: their key cannot move to B (OpenRouter's 409)
      const theirs = await created(
        await api(orgWide, "", {
          method: "POST",
          body: { name: "member's", creator_user_id: "u_member" },
        }),
      );
      await errorOf(
        await api(orgWide, `/${theirs.data.hash}`, {
          method: "PATCH",
          body: { workspace_id: "ws_b" },
        }),
        409,
      );
      // the organization's own key moves
      const moved = await api(orgWide, `/${outside.data.hash}`, {
        method: "PATCH",
        body: { workspace_id: "ws_b" },
      });
      expect(
        ((await moved.json()) as { data: ApiKeyBody }).data.workspace_id,
      ).toBe("ws_b");
    });

    it("stops working when its maker is no longer an owner or admin, or the plan no longer has it", async () => {
      const value = (
        await managementKeys.createManagementKey({
          organizationId: ORG,
          userId: "u_admin",
          name: "admin's",
          access: "read_write",
          expiry: "never",
        })
      ).key;
      expect((await api(value, "")).status).toBe(200);
      await sql`update member set role = 'member' where user_id = 'u_admin'`;
      const demoted = await errorOf(await api(value, ""), 403);
      expect(demoted.metadata?.reason).toBe("creator_not_admin");
      await sql`update member set role = 'admin' where user_id = 'u_admin'`;

      await sql`update plan_feature set is_enabled = false where plan_id = 'standard' and feature = 'managementKeys'`;
      const notInPlan = await errorOf(await api(value, ""), 403);
      expect(notInPlan.metadata?.reason).toBe("not_in_plan");
      await sql`update plan_feature set is_enabled = true where plan_id = 'standard' and feature = 'managementKeys'`;
    });

    it("changes nothing when a PATCH is refused, and refuses a limit too small to store as a bad request", async () => {
      const mk = await makeManagementKey();
      const { data } = await created(
        await api(mk, "", { method: "POST", body: { name: "unchanged" } }),
      );
      // on a plan without a key's own limit, a move with a limit is refused whole
      await sql`update plan_feature set is_enabled = false where plan_id = 'standard' and feature = 'keyLimits'`;
      await errorOf(
        await api(mk, `/${data.hash}`, {
          method: "PATCH",
          body: { workspace_id: "ws_b", limit: 5, name: "renamed" },
        }),
        403,
      );
      await sql`update plan_feature set is_enabled = true where plan_id = 'standard' and feature = 'keyLimits'`;
      const after = (await (await api(mk, `/${data.hash}`)).json()) as {
        data: ApiKeyBody;
      };
      expect(after.data).toMatchObject({
        name: "unchanged",
        workspace_id: data.workspace_id,
      });

      for (const body of [{ name: "tiny", limit: 0.0000004 }]) {
        await errorOf(await api(mk, "", { method: "POST", body }), 400);
      }
      await errorOf(
        await api(mk, `/${data.hash}`, {
          method: "PATCH",
          body: { limit: 0.0000004 },
        }),
        400,
      );
    });

    it("cuts a management key made before staff shortened the platform's maximum lifetime", async () => {
      const value = await makeManagementKey();
      expect((await api(value, "")).status).toBe(200);
      await sql`update management_key set created_at = now() - interval '100 days' where value_hash is not null and expires_at is null and name like 'mk read_write%'`;
      await sql`update key_settings set max_lifetime_seconds = ${90 * 86_400}, default_expiry_seconds = ${30 * 86_400}`;
      const refused = await errorOf(await api(value, ""), 401);
      expect(refused.metadata?.reason).toBe("key_expired");
      await sql`update key_settings set max_lifetime_seconds = null`;
    });

    it("lets a read-only key ask with HEAD, and keeps the day a management key first stopped", async () => {
      const mk = await makeManagementKey("read_only");
      const head = await v1.request("/keys", {
        method: "HEAD",
        headers: { Authorization: `Bearer ${mk}` },
      });
      expect(head.status).toBe(200);

      const [row] = await sql<{ id: string }[]>`
        select id from management_key order by created_at desc limit 1`;
      const id = row?.id ?? "";
      await managementKeys.setManagementKeyDisabled(ORG, "u_owner", id, true);
      await sql`update management_key set disabled_at = now() - interval '9 days' where id = ${id}`;
      await managementKeys.setManagementKeyDisabled(ORG, "u_owner", id, true);
      const [stopped] = await sql<{ days: number }[]>`
        select extract(day from now() - disabled_at)::int as days from management_key where id = ${id}`;
      expect(stopped?.days).toBe(9);
    });
  },
);
