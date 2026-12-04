import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayClient,
  GatewayModel,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// Needs real Postgres: the answers are sums over the ledger. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const SAR = 1_000_000;

// never the gateway this machine's .env.local may name: a fake that knows no call (a test
// that needs the catalog passes its own, gatewayWith), or none at all when a test switches it off
const gatewayState = vi.hoisted(() => ({ isConfigured: true }));
vi.mock("@workspace/gateway-client/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/gateway-client/server")>();
  return {
    ...actual,
    getGateway: () => {
      if (!gatewayState.isConfigured) {
        throw new actual.GatewayNotConfiguredError();
      }
      return fakeGatewayClient();
    },
  };
});

/** A gateway that only knows its model catalog. */
const gatewayWith = (models: GatewayModel[]): GatewayClient =>
  fakeGatewayClient({
    listProviderKeys: async () => [],
    listModels: async () => models,
  });

describe.skipIf(!adminUrl)("OpenRouter-compatible /api/v1", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let v1Router: typeof import("../router").v1Router;
  let hashKey: typeof import("../../keys/keys").hashKey;
  let models: typeof import("../models");
  let seq = 0;

  const createOrganization = async () => {
    const id = `org_v1_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    return id;
  };

  const createKey = async (
    organizationId: string,
    options: {
      limit?: number;
      reset?: string;
      disabled?: boolean;
      expiresAt?: Date;
    } = {},
  ) => {
    const n = ++seq;
    const value = `sk-bf-v1-test-key-${n}-${"x".repeat(24)}`;
    const virtualKeyId = `vk_v1_${n}`;
    // a key expires after it was created (api_key_expires_after_created): an expired one is an hour old
    const createdAt = options.expiresAt
      ? new Date(options.expiresAt.getTime() - 3_600_000)
      : new Date();
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, limit_micro_sar, limit_reset, disabled_at, expires_at, created_at, workspace_id)
      values (${`key_${n}`}, ${organizationId}, 'user_1', ${`key ${n}`}, ${virtualKeyId}, 'sk-bf-v1-tes', ${hashKey(value)},
              ${options.limit ?? null}, ${options.reset ?? null}, ${options.disabled ? new Date() : null}, ${options.expiresAt ?? null}, ${createdAt},
              (select id from workspace where organization_id = ${organizationId} and is_default))`;
    return { value, virtualKeyId };
  };

  let entrySeq = 0;
  const entry = async (
    organizationId: string,
    kind: string,
    amount: number,
    options: { virtualKeyId?: string; createdAt?: string } = {},
  ) => {
    const id = `entry_v1_${++entrySeq}`;
    await sql.unsafe(
      `insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, created_at,
         cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
       values ($1, $2, $3, $4, $1, $5, ${options.createdAt ?? "now()"}, $6, $7, $8, $9)`,
      // a charge says its USD cost and rates, as the gateway writes it
      kind === "usage"
        ? [
            id,
            organizationId,
            amount,
            kind,
            options.virtualKeyId ?? null,
            Math.round(-amount / 3.75),
            3_750_000,
            0,
            3_750_000,
          ]
        : [
            id,
            organizationId,
            amount,
            kind,
            options.virtualKeyId ?? null,
            null,
            null,
            null,
            null,
          ],
    );
    await sql`insert into credit_account (organization_id, balance) values (${organizationId}, ${amount})
      on conflict (organization_id) do update set balance = credit_account.balance + ${amount}`;
  };

  const get = (path: string, headers: Record<string, string> = {}) =>
    v1Router.request(path, { headers });

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    ({ v1Router } = await import("../router"));
    ({ hashKey } = await import("../../keys/keys"));
    models = await import("../models");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  describe("authentication errors", () => {
    it.each([
      ["no credentials", {}, "No auth credentials found", "key_missing"],
      [
        "a malformed header",
        { Authorization: "Token abc" },
        "Malformed Authorization header: expected 'Bearer <key>'",
        "key_invalid",
      ],
      [
        "an empty bearer",
        { Authorization: "Bearer " },
        "Malformed Authorization header: expected 'Bearer <key>'",
        "key_invalid",
      ],
      [
        "an unknown key",
        { Authorization: "Bearer sk-bf-nobody" },
        "Invalid API key",
        "key_invalid",
      ],
    ])(
      "401 for %s, with its own message and the error contract's metadata",
      async (_label, headers, message, reason) => {
        const response = await get("/key", headers);
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({
          error: {
            code: 401,
            message,
            metadata: {
              limit_source: "key",
              reason,
              remedy_hint: expect.any(String),
            },
          },
        });
      },
    );

    it("401 for a disabled key and for an expired one", async () => {
      const org = await createOrganization();
      const disabled = await createKey(org, { disabled: true });
      const expired = await createKey(org, {
        expiresAt: new Date(Date.now() - 1000),
      });

      const a = await get("/key", {
        Authorization: `Bearer ${disabled.value}`,
      });
      const b = await get("/credits", {
        Authorization: `Bearer ${expired.value}`,
      });
      expect([a.status, b.status]).toEqual([401, 401]);
      expect(await a.json()).toMatchObject({
        error: {
          code: 401,
          message: "This API key is disabled",
          metadata: { limit_source: "key", reason: "key_disabled" },
        },
      });
      expect(await b.json()).toMatchObject({
        error: {
          code: 401,
          message: "This API key has expired",
          metadata: { limit_source: "key", reason: "key_expired" },
        },
      });
    });

    it("accepts the key in x-api-key, as Anthropic SDK clients send it", async () => {
      const org = await createOrganization();
      const { value } = await createKey(org);
      expect((await get("/key", { "x-api-key": value })).status).toBe(200);
    });
  });

  describe("GET /key", () => {
    it("reports usage per window and what the limit still allows, counting open holds", async () => {
      const org = await createOrganization();
      const { value, virtualKeyId } = await createKey(org, {
        limit: 10 * SAR,
        reset: "monthly",
      });
      const other = await createKey(org);

      await entry(org, "top_up", 100 * SAR);
      await entry(org, "usage", -2 * SAR, { virtualKeyId });
      // last month: counts in usage, not in usage_monthly or against a monthly limit
      await entry(org, "usage", -3 * SAR, {
        virtualKeyId,
        // the month starts in the platform's zone, Saudi time
        createdAt:
          "(date_trunc('month', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC' - interval '1 day'",
      });
      // another key of the same organization: not this key's usage
      await entry(org, "usage", -7 * SAR, { virtualKeyId: other.virtualKeyId });
      await sql`insert into credit_reservation (id, organization_id, amount, expires_at, virtual_key_id, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values ('res_v1', ${org}, ${SAR}, now() + interval '1 minute', ${virtualKeyId}, 3750000, 0, 3750000)`;

      const response = await get("/key", { Authorization: `Bearer ${value}` });
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: Record<string, unknown>;
      };
      expect(data).toMatchObject({
        label: "sk-bf-v1-tes…",
        limit: 10,
        limit_reset: "monthly",
        // the first of next month, 00:00 in Saudi time (UTC+3 all year): 21:00 UTC the day before
        limit_resets_at: new Date(
          Date.UTC(
            new Date(Date.now() + 3 * 3_600_000).getUTCFullYear(),
            new Date(Date.now() + 3 * 3_600_000).getUTCMonth() + 1,
            1,
          ) -
            3 * 3_600_000,
        ).toISOString(),
        limit_remaining: 7, // 10 - 2 this month - 1 held
        usage: 5,
        usage_monthly: 2,
        // amounts are the account's currency
        currency: "SAR",
        is_management_key: false,
        disabled: false,
        expires_at: null,
      });
      expect(JSON.stringify(data)).not.toContain(virtualKeyId);
    });

    it("lists every budget the key is held to, the one that blocks first, and the free requests of today, in OpenRouter's shape", async () => {
      const org = await createOrganization();
      const { value, virtualKeyId } = await createKey(org, {
        limit: 10 * SAR,
        reset: "monthly",
      });
      const other = await createKey(org);
      const [{ id: workspaceId } = { id: "" }] = await sql<{ id: string }[]>`
        select id from workspace where organization_id = ${org} and is_default`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values ('user_1', 'user_1', 'user_1@example.com', true, now(), now()) on conflict do nothing`;
      // this key charged 2 and holds 1; the member's other key in the workspace charged 4
      for (const [id, vk, amount] of [
        ["a", virtualKeyId, 2 * SAR],
        ["b", other.virtualKeyId, 4 * SAR],
      ] as const) {
        await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id,
                                                   cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
          values (${`${org}_${id}`}, ${org}, ${-amount}, 'usage', ${`${org}_${id}`}, ${vk}, ${workspaceId}, 'user_1', 0, 3750000, 0, 3750000)`;
      }
      await sql`insert into credit_reservation (id, organization_id, amount, expires_at, virtual_key_id, workspace_id, member_user_id,
                                                usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values (${`${org}_hold`}, ${org}, ${SAR}, now() + interval '1 minute', ${virtualKeyId}, ${workspaceId}, 'user_1', 3750000, 0, 3750000)`;
      const budgetIds = await sql<{ id: string }[]>`
        insert into workspace_budget (workspace_id, "window", limit_micro_sar)
        values (${workspaceId}, 'daily', ${5 * SAR}), (${workspaceId}, 'lifetime', ${100 * SAR})
        returning id::text as id`;
      const [{ id: memberBudgetId } = { id: "" }] = await sql<{ id: string }[]>`
        insert into member_budget (organization_id, user_id, "window", limit_micro_sar)
        values (${org}, 'user_1', 'weekly', ${20 * SAR}) returning id::text as id`;
      await sql`insert into free_request_day (organization_id, day, requests)
        values (${org}, (now() at time zone platform_time_zone())::date, 3)`;
      const [ends] = await sql<
        { daily: string; weekly: string; monthly: string }[]
      >`
        select to_char(key_limit_window_end('daily', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as daily,
               to_char(key_limit_window_end('weekly', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as weekly,
               to_char(key_limit_window_end('monthly', now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as monthly`;

      const response = await get("/key", { Authorization: `Bearer ${value}` });
      const { data } = (await response.json()) as {
        data: { created_at: string };
      };
      const workspaceDaily = {
        scope: "workspace",
        budget_id: budgetIds[0]?.id,
        limit_sar: 5,
        spend_sar: 7,
        // spent: what is left is below zero, as OpenRouter's
        remaining_sar: -2,
        reset_interval: "daily",
        resets_at: ends?.daily,
        // the product has no customer provider keys: none of their spend is counted
        include_byok: false,
      };
      expect(data).toEqual({
        label: "sk-bf-v1-tes…",
        name: expect.any(String),
        limit: 10,
        limit_remaining: 7,
        limit_reset: "monthly",
        limit_resets_at: ends?.monthly,
        include_byok_in_limit: false,
        usage: 2,
        usage_daily: 2,
        usage_weekly: 2,
        usage_monthly: 2,
        // in the order the credits plugin checks them
        budgets: [
          {
            scope: "key_limit",
            budget_id: null,
            limit_sar: 10,
            spend_sar: 3,
            remaining_sar: 7,
            reset_interval: "monthly",
            resets_at: ends?.monthly,
            include_byok: false,
          },
          workspaceDaily,
          {
            scope: "workspace",
            budget_id: budgetIds[1]?.id,
            limit_sar: 100,
            spend_sar: 7,
            remaining_sar: 93,
            reset_interval: null,
            resets_at: null,
            include_byok: false,
          },
          {
            scope: "member",
            budget_id: memberBudgetId,
            limit_sar: 20,
            spend_sar: 7,
            remaining_sar: 13,
            reset_interval: "weekly",
            resets_at: ends?.weekly,
            include_byok: false,
          },
        ],
        // the one that is spent blocks first
        effective_budget: workspaceDaily,
        is_free_tier: true,
        free_model_daily_requests: { used: 3, limit: 50, remaining: 47 },
        currency: "SAR",
        is_management_key: false,
        is_provisioning_key: false,
        creator_user_id: "user_1",
        organization_id: org,
        workspace_id: workspaceId,
        disabled: false,
        expires_at: null,
        created_at: data.created_at,
      });

      // with no budget spent, the one with the least left; an account that bought credit is not on the free tier
      await sql`delete from workspace_budget where workspace_id = ${workspaceId} and "window" = 'daily'`;
      await entry(org, "top_up", 100 * SAR);
      const after = (await (
        await get("/key", { Authorization: `Bearer ${value}` })
      ).json()) as {
        data: {
          effective_budget: { scope: string };
          is_free_tier: boolean;
          free_model_daily_requests: unknown;
        };
      };
      expect(after.data.effective_budget.scope).toBe("key_limit");
      expect(after.data.is_free_tier).toBe(false);
      expect(after.data.free_model_daily_requests).toEqual({
        used: 3,
        limit: 1000,
        remaining: 997,
      });
    });

    it("has no limit fields for a key without a limit", async () => {
      const org = await createOrganization();
      const { value } = await createKey(org);
      const { data } = (await (
        await get("/key", { Authorization: `Bearer ${value}` })
      ).json()) as { data: Record<string, unknown> };
      expect(data).toMatchObject({
        limit: null,
        limit_remaining: null,
        limit_reset: null,
        limit_resets_at: null,
        usage: 0,
        budgets: [],
        effective_budget: null,
        is_free_tier: true,
        free_model_daily_requests: { used: 0, limit: 50, remaining: 50 },
      });
    });

    it("says when each limit window starts again, in the platform's zone, with the functions the credits plugin counts by", async () => {
      // a Friday afternoon (UTC wall-clock); the windows are the database's (migrations 0040, 0068),
      // cut in Saudi time: midnight there is 21:00 UTC
      const [ends] = await sql<
        { daily: string; weekly: string; monthly: string; monday: string }[]
      >`select key_limit_window_end('daily', '2026-11-27 15:00')::text as daily,
               key_limit_window_end('weekly', '2026-11-27 15:00')::text as weekly,
               key_limit_window_end('monthly', '2026-11-27 15:00')::text as monthly,
               key_limit_window_end('weekly', '2026-11-29 21:00')::text as monday`;
      expect(ends).toEqual({
        daily: "2026-11-27 21:00:00",
        weekly: "2026-11-29 21:00:00",
        monthly: "2026-11-30 21:00:00",
        // Monday 00:00 in Riyadh (Sunday 21:00 UTC): the week ends a week later
        monday: "2026-12-06 21:00:00",
      });
    });
  });

  describe("GET /models", () => {
    // our price table (ADMIN-09, ADR 0018) is what the catalog shows, not the
    // gateway's datasheet: these prices differ from the catalog's on purpose
    const price = async (
      provider: string,
      model: string,
      input: string,
      output: string,
      cacheRead: string | null = null,
    ) => {
      await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, cache_read_usd, source, created_by)
        values (${provider}, ${model}, now() - interval '1 minute', ${input}, ${output}, ${cacheRead}, 'manual', 'staff')`;
    };
    // the catalog's record (SPEC B1): only a published model is listed, under its record
    const record = async (
      provider: string,
      model: string,
      status: "draft" | "published" | "hidden" = "published",
      fields: { inputModalities?: string[]; description?: string } = {},
    ) => {
      const id = `${provider}/${model}`;
      await sql`insert into catalog_model (id, name, status, input_modalities, description)
        values (${id}, ${model}, ${status}, ${fields.inputModalities ?? ["text"]}, ${fields.description ?? ""})`;
      await sql`insert into catalog_model_endpoint (model_id, provider, provider_model)
        values (${id}, ${provider}, ${model})`;
    };

    beforeAll(async () => {
      await price(
        "openai",
        "gpt-4o-mini",
        "0.00000015",
        "0.0000006",
        "0.000000075",
      );
      await price("anthropic", "claude-x", "0.000003", "0.00001");
      await price("openai", "old", "0.0000001", "0.0000001");
      await price("humain", "allam-34b", "0.000001", "0.000002");
      await price("humain", "gpt-oss-120b", "0.000001", "0.000002");
      await record("openai", "gpt-4o-mini", "published", {
        inputModalities: ["text", "image"],
      });
      await record("anthropic", "claude-x");
      await record("openai", "old");
      await record("humain", "allam-34b");
      await record("humain", "gpt-oss-120b");
      // a later version is not in force yet: the catalog shows the one before it
      await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, source, created_by)
        values ('anthropic', 'claude-x', now() + interval '1 day', '0.5', '0.5', 'manual', 'staff')`;
    });

    it("shows each servable model at our price in force, no markup, as decimal strings", async () => {
      models.clearModelCache();

      const { data } = await models.listPublicModels(
        gatewayWith([
          {
            name: "gpt-4o-mini",
            provider: "openai",
            context_length: 128_000,
            max_output_tokens: 16_384,
            input_cost_per_token: 0.00000015,
            output_cost_per_token: 0.0000006,
            cache_read_input_token_cost: 0.000000075,
            architecture: {
              modality: "text+image->text",
              input_modalities: ["text", "image"],
              output_modalities: ["text"],
            },
          },
          {
            name: "claude-x",
            provider: "anthropic",
            input_cost_per_token: 0.000003,
            // the datasheet's price; ours (0.00001) is what is charged and shown
            output_cost_per_token: 0.000015,
          },
          {
            name: "unpriced",
            provider: "anthropic",
            input_cost_per_token: 0.000001,
          },
          {
            // the datasheet prices it, we do not (yet): not offered
            name: "not-ours",
            provider: "openai",
            input_cost_per_token: 0.000001,
            output_cost_per_token: 0.000002,
          },
          {
            name: "old",
            provider: "openai",
            input_cost_per_token: 1e-7,
            output_cost_per_token: 1e-7,
            is_deprecated: true,
          },
        ]),
      );

      // a model the gateway marks deprecated is still served, so it is listed
      expect(data.map((model) => model.id)).toEqual([
        "anthropic/claude-x",
        "openai/gpt-4o-mini",
        "openai/old",
      ]);
      expect(data[1]).toEqual({
        id: "openai/gpt-4o-mini",
        name: "gpt-4o-mini",
        description: "",
        created: null,
        context_length: 128_000,
        architecture: {
          modality: "text+image->text",
          input_modalities: ["text", "image"],
          output_modalities: ["text"],
          tokenizer: null,
        },
        // the provider's price as it is: 0.15 per million
        pricing: {
          prompt: "0.00000015",
          completion: "0.0000006",
          input_cache_read: "0.000000075",
        },
        // the same × the seeded rate, 3.75, exactly: what a request is charged per token
        pricing_sar: {
          prompt: "0.0000005625",
          completion: "0.00000225",
          input_cache_read: "0.00000028125",
        },
        usd_to_sar_rate: "3.75",
        top_provider: {
          context_length: 128_000,
          max_completion_tokens: 16_384,
        },
        is_free: false,
        expiration_date: null,
        replacement_model: null,
      });
      // our price, not the datasheet's 0.000015, and not the version that starts tomorrow
      expect(data[0]?.pricing).toEqual({
        prompt: "0.000003",
        completion: "0.00001",
      });
      expect(data[0]?.pricing_sar).toEqual({
        prompt: "0.00001125",
        completion: "0.0000375",
      });

      // with the bank's 2.5% the SAR prices use the effective rate, 3.84375
      await sql`update pricing_settings set fx_spread_bps = 250 where id = 1`;
      models.clearModelCache();
      try {
        const { data: withSpread } = await models.listPublicModels(
          gatewayWith([
            {
              name: "gpt-4o-mini",
              provider: "openai",
              input_cost_per_token: 0.00000015,
              output_cost_per_token: 0.0000006,
            },
          ]),
        );
        // 0.15 per million × 3.84375
        expect(withSpread[0]).toMatchObject({
          pricing: { prompt: "0.00000015" },
          pricing_sar: { prompt: "0.0000005765625" },
          usd_to_sar_rate: "3.84375",
        });
      } finally {
        await sql`update pricing_settings set fx_spread_bps = 0 where id = 1`;
        models.clearModelCache();
      }
    });

    it("lists an image model at its image prices, as OpenRouter's image fields (C8)", async () => {
      await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, other_rates, source, created_by)
        values ('openai', 'gpt-image-x', now() - interval '1 minute', '0.000005', null,
                ${sql.json({ output_cost_per_image_token: "0.00004", output_cost_per_image_above_1024_and_1024_pixels_high_quality: "0.167" })},
                'manual', 'staff')`;
      await sql`insert into catalog_model (id, name, status, output_modalities) values ('openai/gpt-image-x', 'gpt-image-x', 'published', ${["image"]})`;
      await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('openai/gpt-image-x', 'openai', 'gpt-image-x')`;
      models.clearModelCache();
      try {
        // priced by tokens, with no most tokens per image set: the credits plugin refuses it, so it is not listed
        const unset = await models.listPublicModels(
          gatewayWith([{ name: "gpt-image-x", provider: "openai" }]),
        );
        expect(unset.data).toEqual([]);
        await sql`update catalog_model_endpoint set image_output_tokens_max = 6240 where model_id = 'openai/gpt-image-x'`;
        models.clearModelCache();
        const { data } = await models.listPublicModels(
          gatewayWith([{ name: "gpt-image-x", provider: "openai" }]),
        );
        expect(data).toHaveLength(1);
        expect(data[0]).toMatchObject({
          id: "openai/gpt-image-x",
          architecture: { output_modalities: ["image"] },
          pricing: {
            prompt: "0.000005",
            // its output tokens are image tokens: the completion price is theirs
            completion: "0.00004",
            image_token: "0.00004",
          },
          pricing_sar: { image_token: "0.00015" },
          is_free: false,
        });
        // priced only by the text output rate, as some providers' image rows are: the same rule
        await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, other_rates, source, created_by)
          values ('fireworks', 'flux-x', now() - interval '1 minute', '0', '0.00001', ${sql.json({ output_cost_per_image: "0.01" })}, 'manual', 'staff')`;
        await sql`insert into catalog_model (id, name, status, output_modalities) values ('fireworks/flux-x', 'flux-x', 'published', ${["image"]})`;
        await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('fireworks/flux-x', 'fireworks', 'flux-x')`;
        models.clearModelCache();
        const flux = await models.listPublicModels(
          gatewayWith([{ name: "flux-x", provider: "fireworks" }]),
        );
        expect(flux.data).toEqual([]);
        // a speech model with token prices is not on this list either (OpenRouter lists speech apart)
        await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, source, created_by)
          values ('openai', 'tts-x', now() - interval '1 minute', '0.0000006', '0.00001', 'manual', 'staff')`;
        await sql`insert into catalog_model (id, name, status, output_modalities) values ('openai/tts-x', 'tts-x', 'published', ${["audio"]})`;
        await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('openai/tts-x', 'openai', 'tts-x')`;
        models.clearModelCache();
        const tts = await models.listPublicModels(
          gatewayWith([{ name: "tts-x", provider: "openai" }]),
        );
        expect(tts.data).toEqual([]);
        // nor a transcription model, which has token prices too (OpenRouter serves them apart)
        await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, other_rates, source, created_by)
          values ('openai', 'stt-x', now() - interval '1 minute', '0.0000025', '0.00001', ${sql.json({ input_cost_per_second: "0.0001" })}, 'manual', 'staff')`;
        await sql`insert into catalog_model (id, name, status, input_modalities, output_modalities) values ('openai/stt-x', 'stt-x', 'published', ${["audio"]}, ${["text"]})`;
        await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('openai/stt-x', 'openai', 'stt-x')`;
        models.clearModelCache();
        const stt = await models.listPublicModels(
          gatewayWith([{ name: "stt-x", provider: "openai" }]),
        );
        expect(stt.data).toEqual([]);
      } finally {
        await sql`delete from catalog_model where id in ('openai/gpt-image-x', 'fireworks/flux-x', 'openai/tts-x', 'openai/stt-x')`;
        models.clearModelCache();
      }
    });

    it("lists speech and transcription models apart, as OpenRouter does, only those the gateway serves (C8)", async () => {
      const audio = await import("../audio-models");
      const add = async (
        model: string,
        input: string[],
        output: string[],
        rates: Record<string, string>,
        tokenRates: [string | null, string | null] = [null, null],
      ) => {
        await sql`insert into model_price (provider, model, effective_from, input_usd, output_usd, other_rates, source, created_by)
          values ('openai', ${model}, now() - interval '1 minute', ${tokenRates[0]}, ${tokenRates[1]}, ${sql.json(rates)}, 'manual', 'staff')`;
        await sql`insert into catalog_model (id, name, status, input_modalities, output_modalities)
          values (${`openai/${model}`}, ${model}, 'published', ${input}, ${output})`;
        await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values (${`openai/${model}`}, 'openai', ${model})`;
      };
      // per character: served as it is
      await add("tts-c", ["text"], ["audio"], {
        input_cost_per_character: "0.000015",
      });
      // by output audio tokens: served only once staff set a figure
      await add(
        "tts-t",
        ["text"],
        ["audio"],
        { output_cost_per_audio_token: "0.000012" },
        ["0.0000006", null],
      );
      // by output audio tokens, with the model's most output in the price list: served without a figure
      await add(
        "tts-m",
        ["text"],
        ["audio"],
        { output_cost_per_audio_token: "0.000009" },
        ["0.0000005", null],
      );
      // per second of audio heard
      await add("stt-s", ["audio"], ["text"], {
        input_cost_per_second: "0.000075",
      });
      // by tokens: served only once staff set both figures
      await add(
        "stt-t",
        ["audio"],
        ["text"],
        {
          input_cost_per_second: "0.0001",
          input_cost_per_audio_token: "0.000006",
        },
        ["0.0000025", "0.00001"],
      );
      // by tokens only, as Gemini's: a transcription model once staff set its figures, a chat
      // model that hears audio until then
      await add(
        "stt-g",
        ["text", "audio"],
        ["text"],
        { input_cost_per_audio_token: "0.000002" },
        ["0.000002", "0.000012"],
      );
      const gateway = gatewayWith([
        ...["tts-c", "tts-t", "stt-s", "stt-t", "stt-g"].map((name) => ({
          name,
          provider: "openai",
        })),
        { name: "tts-m", provider: "openai", max_output_tokens: 16_384 },
      ]);
      try {
        audio.clearAudioModelCache();
        let listed = await audio.listAudioModels(gateway);
        expect(listed.speech.map((m) => m.id).sort()).toEqual([
          "openai/tts-c",
          "openai/tts-m",
        ]);
        expect(listed.transcription.map((m) => m.id)).toEqual(["openai/stt-s"]);
        expect(
          listed.speech.find((m) => m.id === "openai/tts-c"),
        ).toMatchObject({
          input_modalities: [{ type: "text" }],
          output_modalities: [{ type: "speech" }],
          endpoints: [{ provider_slug: "openai" }],
          pricing: { input_character: "0.000015" },
          // at the seeded 3.75
          pricing_sar: { input_character: "0.00005625" },
        });
        expect(listed.transcription[0]).toMatchObject({
          architecture: {
            input_modalities: ["audio"],
            output_modalities: ["text"],
          },
          pricing: { input_second: "0.000075" },
        });
        await sql`update catalog_model_endpoint set speech_output_tokens_per_1k_chars = 2000 where provider_model = 'tts-t'`;
        await sql`update catalog_model_endpoint set transcription_audio_tokens_per_minute = 600, transcription_output_tokens_per_minute = 300 where provider_model in ('stt-t', 'stt-g')`;
        audio.clearAudioModelCache();
        listed = await audio.listAudioModels(gateway);
        expect(listed.speech.map((m) => m.id).sort()).toEqual([
          "openai/tts-c",
          "openai/tts-m",
          "openai/tts-t",
        ]);
        expect(listed.transcription.map((m) => m.id).sort()).toEqual([
          "openai/stt-g",
          "openai/stt-s",
          "openai/stt-t",
        ]);
        // and none of them on the general list
        models.clearModelCache();
        const general = await models.listPublicModels(gateway);
        expect(general.data).toEqual([]);
      } finally {
        await sql`delete from catalog_model where id in ('openai/tts-c', 'openai/tts-t', 'openai/tts-m', 'openai/stt-s', 'openai/stt-t', 'openai/stt-g')`;
        audio.clearAudioModelCache();
        models.clearModelCache();
      }
    });

    it("lists only published models, under what staff wrote, the gateway's creation time unless staff set a release day", async () => {
      await price("openai", "gpt-new", "0.000001", "0.000002");
      await record("openai", "gpt-new", "draft");
      await price("openai", "gpt-gone", "0.000001", "0.000002");
      await record("openai", "gpt-gone", "hidden");
      await sql`update catalog_model set name = 'GPT-4o mini', description = 'Small and fast.',
        output_modalities = array['text'], released_on = '2024-07-18' where id = 'openai/gpt-4o-mini'`;
      models.clearModelCache();
      const priced = {
        input_cost_per_token: 0.000001,
        output_cost_per_token: 0.000002,
      };
      try {
        const { data } = await models.listPublicModels(
          gatewayWith([
            { name: "gpt-4o-mini", provider: "openai", ...priced, created: 1 },
            { name: "gpt-new", provider: "openai", ...priced, created: 2 },
            { name: "gpt-gone", provider: "openai", ...priced, created: 3 },
            { name: "claude-x", provider: "anthropic", ...priced, created: 4 },
          ]),
        );

        // priced, but a draft and a hidden model are neither listed nor served
        expect(data.map((model) => model.id)).toEqual([
          "openai/gpt-4o-mini",
          "anthropic/claude-x",
        ]);
        expect(data[0]).toMatchObject({
          name: "GPT-4o mini",
          description: "Small and fast.",
          // 2024-07-18 at midnight UTC, in Unix seconds
          created: 1_721_260_800,
          architecture: {
            modality: "text+image->text",
            input_modalities: ["text", "image"],
            output_modalities: ["text"],
          },
        });
        expect(data[1]).toMatchObject({ name: "claude-x", created: 4 });
      } finally {
        await sql`update catalog_model set name = 'gpt-4o-mini', description = '', released_on = null
          where id = 'openai/gpt-4o-mini'`;
        models.clearModelCache();
      }
    });

    it("lists the newest models first, those without a creation time last", async () => {
      models.clearModelCache();
      const priced = {
        input_cost_per_token: 0.000001,
        output_cost_per_token: 0.000002,
      };

      const { data } = await models.listPublicModels(
        gatewayWith([
          { name: "old", provider: "openai", ...priced, created: 100 },
          { name: "gpt-4o-mini", provider: "openai", ...priced, created: 300 },
          { name: "allam-34b", provider: "humain", ...priced },
          { name: "claude-x", provider: "anthropic", ...priced, created: 200 },
          { name: "gpt-oss-120b", provider: "humain", ...priced },
        ]),
      );

      expect(data.map((model) => [model.id, model.created])).toEqual([
        ["openai/gpt-4o-mini", 300],
        ["anthropic/claude-x", 200],
        ["openai/old", 100],
        // no time: after the rest, by id
        ["humain/allam-34b", null],
        ["humain/gpt-oss-120b", null],
      ]);
      models.clearModelCache();
    });

    describe("for an organization with a data policy", () => {
      const catalog: GatewayModel[] = [
        {
          name: "allam-34b",
          provider: "humain",
          input_cost_per_token: 0.000001,
          output_cost_per_token: 0.000002,
          accessible_by_keys: ["k_riyadh"],
        },
        {
          name: "gpt-oss-120b",
          provider: "humain",
          input_cost_per_token: 0.000001,
          output_cost_per_token: 0.000002,
          // served only by a key the policy does not allow
          accessible_by_keys: ["k_other"],
        },
        {
          // the gateway returns a provider that has none of the keys unfiltered
          name: "gpt-4o-mini",
          provider: "openai",
          input_cost_per_token: 0.00000015,
          output_cost_per_token: 0.0000006,
        },
      ];
      const recording = (seen: (string[] | undefined)[]): GatewayClient => ({
        ...gatewayWith(catalog),
        listModels: async (keyIds) => {
          seen.push(keyIds);
          return catalog;
        },
      });

      it("lists only the models an allowed provider key serves", async () => {
        models.clearModelCache();
        const seen: (string[] | undefined)[] = [];
        const { data } = await models.listPublicModels(
          recording(seen),
          undefined,
          {
            allowAll: false,
            providers: [{ provider: "humain", keyIds: ["k_riyadh"] }],
          },
        );
        expect(seen).toEqual([["k_riyadh"]]);
        expect(data.map((model) => model.id)).toEqual(["humain/allam-34b"]);
      });

      it("lists speech and transcription models under the same policy (C8)", async () => {
        const audio = await import("../audio-models");
        const seen: (string[] | undefined)[] = [];
        audio.clearAudioModelCache();
        const listed = await audio.listAudioModels(recording(seen), undefined, {
          allowAll: false,
          providers: [{ provider: "humain", keyIds: ["k_riyadh"] }],
        });
        // the gateway is asked about the policy's keys only, and nothing outside them is listed
        expect(seen).toEqual([["k_riyadh"]]);
        expect([...listed.speech, ...listed.transcription]).toEqual([]);
        expect(
          await audio.listAudioModels(recording([]), undefined, {
            allowAll: false,
            providers: [],
          }),
        ).toEqual({ speech: [], transcription: [] });
      });

      it("lists nothing, without asking the gateway, when the policy allows no endpoint", async () => {
        const seen: (string[] | undefined)[] = [];
        const { data } = await models.listPublicModels(
          recording(seen),
          undefined,
          { allowAll: false, providers: [] },
        );
        expect(data).toEqual([]);
        expect(seen).toEqual([]);
      });

      it("keeps the public catalog and a policy's list apart", async () => {
        models.clearModelCache();
        const gateway = recording([]);
        const strict = {
          allowAll: false as const,
          providers: [{ provider: "humain", keyIds: ["k_riyadh"] }],
        };
        const open = await models.listPublicModels(gateway);
        expect(open.data).toHaveLength(3);
        expect(
          (await models.listPublicModels(gateway, undefined, strict)).data,
        ).toHaveLength(1);
        // the cached public catalog is still whole
        expect((await models.listPublicModels(gateway)).data).toHaveLength(3);
      });

      it("refuses a key that is not valid rather than showing it the whole catalog", async () => {
        for (const headers of [
          { authorization: "Bearer sk-bf-not-a-real-key" },
          { authorization: "Basic abc" },
        ]) {
          const response = await get("/models", headers);
          expect(response.status).toBe(401);
        }
      });
    });

    it("is public, and answers 503 in OpenRouter's shape when the gateway is not reachable", async () => {
      models.clearModelCache();
      gatewayState.isConfigured = false;
      let response: Response;
      try {
        response = await get("/models");
      } finally {
        gatewayState.isConfigured = true;
      }
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await response.json()).toEqual({
        error: {
          code: 503,
          message: "The model catalog is unavailable. Try again shortly.",
          metadata: {
            limit_source: "service",
            reason: "catalog_unavailable",
            remedy_hint: expect.any(String),
            retry_after_seconds: 5,
          },
        },
      });
    });
  });

  describe("GET /credits", () => {
    // OpenRouter's reference: the route takes a management key (docs/platform/plans/openrouter-alignment.md, A3)
    let managementSeq = 0;
    const createManagementKey = async (
      organizationId: string,
      options: {
        workspace?: boolean;
        access?: "read_write" | "read_only";
        disabled?: boolean;
        expired?: boolean;
      } = {},
    ) => {
      const n = ++managementSeq;
      const userId = `manager_${n}`;
      const value = `sk-bf-mgmt-v1-test-${n}-${"y".repeat(24)}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${userId}, ${`${userId}@example.com`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`member_${n}`}, ${organizationId}, ${userId}, 'owner', now())`;
      await sql`insert into management_key (id, organization_id, workspace_id, name, prefix, value_hash, access, created_by, disabled_at, expires_at, created_at)
        values (${`mk_${n}`}, ${organizationId},
                ${options.workspace ? sql`(select id from workspace where organization_id = ${organizationId} and is_default)` : null},
                'm', 'sk-bf-mgmt-v', ${hashKey(value)}, ${options.access ?? "read_write"}, ${userId},
                ${options.disabled ? new Date() : null},
                ${options.expired ? new Date(Date.now() - 1000) : null},
                ${options.expired ? new Date(Date.now() - 3_600_000) : new Date()})`;
      return value;
    };
    const credits = (key?: string) =>
      get("/credits", key ? { Authorization: `Bearer ${key}` } : {});

    it("returns totals whose difference is the organization's balance, to a management key of the organization", async () => {
      const org = await createOrganization();
      const key = await createManagementKey(org, { access: "read_only" });
      await entry(org, "top_up", 25 * SAR);
      await entry(org, "usage", -1_500_000);
      await entry(org, "refund", -5 * SAR);
      await entry(org, "adjustment", 2 * SAR);

      const response = await credits(key);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { total_credits: 22, total_usage: 1.5, currency: "SAR" },
      });
      // 22 - 1.5 = 20.5 = 25 - 1.5 - 5 + 2
    });

    it("answers only for the key's own organization", async () => {
      const mine = await createOrganization();
      const theirs = await createOrganization();
      const key = await createManagementKey(mine);
      await entry(theirs, "top_up", 99 * SAR);
      expect(await (await credits(key)).json()).toEqual({
        data: { total_credits: 0, total_usage: 0, currency: "SAR" },
      });
    });

    it("403 for an API key: only a management key reads credits", async () => {
      const org = await createOrganization();
      const { value } = await createKey(org);
      await entry(org, "top_up", 25 * SAR);

      const response = await credits(value);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: 403,
          message: "This route takes a management key.",
          metadata: {
            limit_source: "management_key",
            reason: "management_key_required",
            remedy_hint:
              "This route takes a management key, not an API key. An owner or admin makes one in the dashboard.",
          },
        },
      });
    });

    it("403 for a management key of one workspace: credits are the organization's", async () => {
      const org = await createOrganization();
      const key = await createManagementKey(org, { workspace: true });

      const response = await credits(key);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: 403,
          message:
            "This management key is for one workspace; credits belong to the organization.",
          metadata: {
            limit_source: "management_key",
            reason: "organization_key_needed",
            remedy_hint:
              "Use a management key made for the whole organization.",
          },
        },
      });
    });

    it("401 without a key, for an unknown key, and for a disabled or expired management key", async () => {
      const org = await createOrganization();
      const disabled = await createManagementKey(org, { disabled: true });
      const expired = await createManagementKey(org, { expired: true });
      const answers = [];
      for (const key of [undefined, "sk-bf-nobody", disabled, expired]) {
        const response = await credits(key);
        const body = (await response.json()) as {
          error: {
            message: string;
            metadata: { limit_source: string; reason: string };
          };
        };
        answers.push([
          response.status,
          body.error.message,
          body.error.metadata.limit_source,
          body.error.metadata.reason,
        ]);
      }
      expect(answers).toEqual([
        [401, "No auth credentials found", "management_key", "key_missing"],
        [401, "Invalid management key", "management_key", "key_invalid"],
        [
          401,
          "This management key is disabled",
          "management_key",
          "key_disabled",
        ],
        [
          401,
          "This management key has expired",
          "management_key",
          "key_expired",
        ],
      ]);
    });
  });
});
