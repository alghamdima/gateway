import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { quantile } from "../quantile";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayClient,
  GatewayModel,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// The model page's figures (docs/platform/plans/model-page.md, stage 2):
// every number from the statistics, the price table or the record, nothing
// shown under the staff's minimum of calls. Real Postgres; skips without it.
const adminUrl = process.env.DATABASE_URL;

// the routes read the gateway through getGateway: this test's gateway lists one model
const gatewayRef = vi.hoisted(() => ({
  current: undefined as
    | import("@workspace/gateway-client/server").GatewayClient
    | undefined,
}));
vi.mock("@workspace/gateway-client/server", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@workspace/gateway-client/server")
  >()),
  getGateway: () => {
    if (!gatewayRef.current) throw new Error("no gateway for this test");
    return gatewayRef.current;
  },
}));
vi.mock("@workspace/auth/server", () => ({
  auth: { api: { getSession: async () => null } },
}));
vi.mock("@workspace/i18n", async () => {
  const z = await import("zod");
  return { getValidationLocale: () => z.locales.en };
});
vi.mock("@workspace/i18n/server", () => ({ getLocaleFromRequest: () => "en" }));

const DAY_MS = 86_400_000;
const BUCKETS = 64;
const latencyBounds = Array.from(
  { length: BUCKETS - 1 },
  (_, i) => 20 * 1.2 ** i,
);
const throughputBounds = Array.from(
  { length: BUCKETS - 1 },
  (_, i) => 0.5 * 1.2 ** i,
);
/** A histogram with every value in one bucket. */
const inBucket = (bucket: number, count: number) =>
  Array.from({ length: BUCKETS }, (_, i) => (i === bucket ? count : 0));

describe("quantile", () => {
  it("interpolates inside the bucket that holds the quantile", () => {
    // ten values between 10 and 20: the median is halfway
    expect(quantile([0, 10, 0, 0], [10, 20, 30], 0.5)).toBe(15);
    expect(quantile([5, 5, 0, 0], [10, 20, 30], 0.5)).toBe(10);
  });

  it("is the last bound for the open last bucket, and null with no values", () => {
    expect(quantile([0, 0, 0, 4], [10, 20, 30], 0.5)).toBe(30);
    expect(quantile([0, 0, 0, 0], [10, 20, 30], 0.5)).toBeNull();
  });
});

describe.skipIf(!adminUrl)("the model page", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let page: typeof import("../model-page");
  let models: typeof import("../../v1/models");
  // the routes read the real clock: the data sits just behind it
  const now = new Date();
  const dayAgo = (days: number) =>
    new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);

  const gateway = {
    listProviderKeys: async () => [
      { id: "k1", name: "k1", provider: "openai", isEnabled: true },
    ],
    // as the gateway does: which keys serve a model is said only when keys are named
    listModels: async (keyIds?: string[]): Promise<GatewayModel[]> => [
      {
        name: "gpt-page",
        provider: "openai",
        input_cost_per_token: 0.000002,
        output_cost_per_token: 0.000008,
        created: 1,
        ...(keyIds?.includes("k1") ? { accessible_by_keys: ["k1"] } : {}),
      } as GatewayModel,
    ],
  } as Partial<GatewayClient> as GatewayClient;

  const stat = async (
    hoursAgo: number,
    fields: {
      tier?: string;
      attempts: number;
      succeeded: number;
      prompt?: number;
      completion?: number;
      reasoning?: number;
      cached?: number;
      inputCost?: number;
      outputCost?: number;
      ttftBucket?: number;
      throughputBucket?: number;
      tools?: [checked: number, invalid: number];
      structured?: [checked: number, invalid: number];
    },
  ) => {
    const hour = new Date(
      Math.floor((now.getTime() - hoursAgo * 3_600_000) / 3_600_000) *
        3_600_000,
    );
    await sql`insert into model_endpoint_stat_hourly (hour, provider, model, provider_key_id, service_tier,
        attempts, succeeded, streamed, prompt_tokens, completion_tokens, reasoning_tokens, cached_read_tokens,
        input_cost_usd, output_cost_usd, cost_usd, latency_ms, time_to_first_token_ms, throughput,
        tool_calls_checked, tool_calls_invalid, structured_checked, structured_invalid)
      values (${hour}, 'openai', 'gpt-page', 'k1', ${fields.tier ?? ""},
        ${fields.attempts}, ${fields.succeeded}, 0, ${fields.prompt ?? 0}, ${fields.completion ?? 0},
        ${fields.reasoning ?? 0}, ${fields.cached ?? 0}, ${fields.inputCost ?? 0}, ${fields.outputCost ?? 0},
        ${(fields.inputCost ?? 0) + (fields.outputCost ?? 0)},
        ${inBucket(20, fields.succeeded)}, ${inBucket(fields.ttftBucket ?? 10, fields.succeeded)},
        ${inBucket(fields.throughputBucket ?? 30, fields.succeeded)},
        ${fields.tools?.[0] ?? 0}, ${fields.tools?.[1] ?? 0}, ${fields.structured?.[0] ?? 0}, ${fields.structured?.[1] ?? 0})`;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    page = await import("../model-page");
    models = await import("../../v1/models");

    await sql`insert into catalog_model (id, name, status, released_on) values ('openai/gpt-page', 'GPT Page', 'published', '2026-11-01')`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('openai/gpt-page', 'openai', 'gpt-page')`;
    // the price changed two days ago: the chart shows both, the table the new one
    await sql`insert into model_price (provider, model, effective_from, created_at, input_usd, output_usd, cache_read_usd, source, created_by)
      values ('openai', 'gpt-page', ${new Date(now.getTime() - 10 * DAY_MS)}, ${new Date(now.getTime() - 10 * DAY_MS)}, '0.000001', '0.000004', null, 'manual', 'staff'),
             ('openai', 'gpt-page', ${new Date(now.getTime() - 2 * DAY_MS)}, ${new Date(now.getTime() - 2 * DAY_MS)}, '0.000002', '0.000008', '0.0000005', 'manual', 'staff')`;
    // the data terms of the key that serves it (ADR 0015)
    await sql`insert into provider_endpoint (key_id, provider, region, retention_days, trains_on_data, agreement, source, verified_on, updated_by)
      values ('k1', 'openai', 'eu', 0, false, 'direct', 'test', '2026-11-01', 'staff')`;
    await sql`insert into endpoint_stat_state (id, latency_bounds_ms, throughput_bounds)
      values (1, ${latencyBounds}, ${throughputBounds})
      on conflict (id) do update set latency_bounds_ms = excluded.latency_bounds_ms, throughput_bounds = excluded.throughput_bounds`;

    // standard tier, an hour ago: enough calls for every figure
    await stat(1, {
      attempts: 30,
      succeeded: 27,
      prompt: 1000,
      completion: 500,
      reasoning: 50,
      cached: 250,
      inputCost: 0.002,
      outputCost: 0.004,
      tools: [25, 5],
      structured: [10, 1],
    });
    // a flex tier with too few calls to show anything
    await stat(1, { tier: "flex", attempts: 5, succeeded: 5, prompt: 10 });
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("is undefined for a model not on offer", async () => {
    models.clearModelCache();
    expect(
      await page.getModelPage("openai/nothing", { now, gateway }),
    ).toBeUndefined();
  });

  it("gives each endpoint its price and the last days' figures, none under the minimum of calls", async () => {
    models.clearModelCache();
    const result = await page.getModelPage("openai/gpt-page", { now, gateway });
    if (!result) throw new Error("not offered");
    const rate = Number(result.model.usd_to_sar_rate);

    expect(result.releasedOn).toBe("2026-11-01");
    expect(result.minCalls).toBe(20);
    expect(result.days).toHaveLength(30);
    expect(result.days.at(-1)).toBe(dayAgo(0));

    const [standard, flex] = result.endpoints;
    expect(standard).toMatchObject({ provider: "openai", serviceTier: "" });
    expect(standard?.pricing.inputSarPerMillion).toBeCloseTo(2 * rate, 9);
    expect(standard?.pricing.outputSarPerMillion).toBeCloseTo(8 * rate, 9);
    expect(standard?.pricing.inputUsdPerMillion).toBeCloseTo(2, 9);

    const summary = standard?.summary;
    expect(summary?.uptime).toBeCloseTo(0.9, 9);
    expect(summary?.cacheHitRate).toBeCloseTo(0.25, 9);
    // the time to first token sits in bucket 10: between bounds 9 and 10
    expect(summary?.latencyMs).toBeGreaterThanOrEqual(latencyBounds[9] ?? 0);
    expect(summary?.latencyMs).toBeLessThanOrEqual(latencyBounds[10] ?? 0);
    expect(summary?.throughput).toBeGreaterThanOrEqual(
      throughputBounds[29] ?? 0,
    );
    // stage 8: 5 of 25 tool calls malformed; only 10 asked for JSON, under the minimum of 20
    expect(summary?.toolCallErrorRate).toBeCloseTo(0.2, 9);
    expect(summary?.structuredOutputErrorRate).toBeNull();
    // what was paid: 0.002 USD for 1,000 prompt tokens
    expect(summary?.effectiveInputSarPerMillion).toBeCloseTo(2 * rate, 6);

    // too few calls on flex: counted, never a figure
    expect(flex).toMatchObject({ serviceTier: "flex" });
    expect(flex?.summary).toMatchObject({
      attempts: 5,
      latencyMs: null,
      throughput: null,
      uptime: null,
      cacheHitRate: null,
    });
  });

  it("charts the listed price each day, and shows token activity only when staff make it public", async () => {
    models.clearModelCache();
    const before = await page.getModelPage("openai/gpt-page", { now, gateway });
    const rate = Number(before?.model.usd_to_sar_rate);
    const days = before?.endpoints[0]?.days ?? [];
    const on = (day: string) => days.find((d) => d.day === day);
    expect(on(dayAgo(5))?.listedInputSarPerMillion).toBeCloseTo(rate, 9);
    expect(on(dayAgo(0))?.listedInputSarPerMillion).toBeCloseTo(2 * rate, 9);
    // before the first price, no listed price
    expect(on(dayAgo(25))?.listedInputSarPerMillion).toBeNull();
    expect(before?.activity).toBeNull();

    await sql`update catalog_settings set is_traffic_public = true`;
    try {
      const after = await page.getModelPage("openai/gpt-page", {
        now,
        gateway,
      });
      const statDay = new Date(
        Math.floor((now.getTime() - 3_600_000) / 3_600_000) * 3_600_000,
      )
        .toISOString()
        .slice(0, 10);
      expect(after?.activity?.find((day) => day.day === statDay)).toEqual({
        day: statDay,
        promptTokens: 1010,
        completionTokens: 500,
        reasoningTokens: 50,
      });
    } finally {
      await sql`update catalog_settings set is_traffic_public = false`;
    }
  });
  it("answers the page and OpenRouter's endpoints route, publicly", async () => {
    models.clearModelCache();
    gatewayRef.current = gateway;
    const { catalogRouter } = await import("../router");
    const { v1Router } = await import("../../v1/router");

    const pageResponse = await catalogRouter.request("/models/openai/gpt-page");
    expect(pageResponse.status).toBe(200);
    expect(await pageResponse.json()).toMatchObject({
      model: { id: "openai/gpt-page" },
      endpoints: [{ provider: "openai" }, { provider: "openai" }],
    });
    expect(
      (await catalogRouter.request("/models/openai/nothing")).status,
    ).not.toBe(200);

    const endpoints = await v1Router.request(
      "/models/openai/gpt-page/endpoints",
    );
    expect(endpoints.status).toBe(200);
    const body = (await endpoints.json()) as {
      data: {
        id: string;
        endpoints: {
          provider_name: string;
          tag: string;
          pricing: { prompt: string | null };
          uptime_last_3d: number | null;
        }[];
      };
    };
    expect(body.data.id).toBe("openai/gpt-page");
    // the USD price per token, as OpenRouter gives it, and null figures below the minimum
    expect(Number(body.data.endpoints[0]?.pricing.prompt)).toBeCloseTo(
      0.000002,
      12,
    );
    expect(body.data.endpoints.map((e) => e.tag)).toEqual([
      "openai",
      "openai/flex",
    ]);
    expect(body.data.endpoints[1]?.uptime_last_3d).toBeNull();
    const missing = await v1Router.request("/models/openai/nothing/endpoints");
    expect(missing.status).toBe(404);
  });
  // stage 9: the catalog list (CAT-01 to CAT-06)
  it("lists each model with its prices, its sort figures and its endpoints' data terms, not their keys", async () => {
    models.clearModelCache();
    const { listCatalog } = await import("../list");
    const list = await listCatalog({ gateway, now });
    // OpenRouter's tabs, in its order, every one shown
    expect(list.outputs.map((o) => o.output)).toEqual([
      "text",
      "image",
      "video",
      "speech",
      "decisions",
      "embeddings",
      "rerank",
      "transcription",
      "audio",
    ]);
    expect(list.outputs.every((o) => o.isEnabled)).toBe(true);
    expect(list.isTrafficPublic).toBe(false);
    const [model] = list.models;
    expect(model?.media).toBeNull();
    const rate = Number(
      (await models.listPublicModels(gateway, now.getTime())).data[0]
        ?.usd_to_sar_rate,
    );
    expect(model).toMatchObject({
      id: "openai/gpt-page",
      author: "openai",
      providers: ["openai"],
      releasedOn: expect.any(String),
      weeklyTokens: null,
      endpoints: [{ region: "eu", retentionDays: 0, trainsOnData: false }],
    });
    expect(model?.pricing.inputSar).toBeCloseTo(2 * rate, 9);
    // 27 answered calls on the standard tier: enough for both sort figures
    expect(model?.latencyMs).not.toBeNull();
    expect(model?.throughput).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain("k1");
  });

  it("keeps a user's pins across sign-outs, one per model", async () => {
    const { listPins, pinModel, unpinModel } = await import("../list");
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values ('pin_user', 'p', 'pin@example.com', true, now(), now())`;
    await pinModel("pin_user", "openai/gpt-page");
    await pinModel("pin_user", "openai/gpt-page");
    await pinModel("pin_user", "openai/other");
    expect((await listPins("pin_user")).sort()).toEqual([
      "openai/gpt-page",
      "openai/other",
    ]);
    await unpinModel("pin_user", "openai/other");
    expect(await listPins("pin_user")).toEqual(["openai/gpt-page"]);
    // they go with the user
    await sql`delete from "user" where id = 'pin_user'`;
    expect(await listPins("pin_user")).toEqual([]);
  });

  it("counts each model's access at the organization's layer with the gateway's allowlist (SPEC ORG-07)", async () => {
    const policy = await import("../../data-policy/policy");
    await sql`insert into organization (id, name, slug, created_at) values ('org_access', 'A', 'org-access', now())`;
    // an open policy reaches every model
    expect(await policy.modelAccessCounts("org_access", gateway)).toEqual({
      available: 1,
      partial: 0,
      unavailable: 0,
    });
    // the model's one endpoint is in the EU: a policy for the US leaves it out
    await sql`insert into organization_data_policy (organization_id, allowed_regions, updated_by)
      values ('org_access', '{us}', 'staff')`;
    expect(await policy.modelAccessCounts("org_access", gateway)).toEqual({
      available: 0,
      partial: 0,
      unavailable: 1,
    });
    await sql`update organization_data_policy set allowed_regions = '{eu}' where organization_id = 'org_access'`;
    expect(await policy.modelAccessCounts("org_access", gateway)).toEqual({
      available: 1,
      partial: 0,
      unavailable: 0,
    });
  });

  it("lists a model at price 0 only when staff marked it free, as free, and hides it while free models are off (CAT-14)", async () => {
    await sql`insert into catalog_model (id, name, status, is_free) values
      ('openai/gift', 'Gift', 'published', true), ('openai/typo', 'Typo', 'published', false)`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values
      ('openai/gift', 'openai', 'gift'), ('openai/typo', 'openai', 'typo')`;
    await sql`insert into model_price (provider, model, effective_from, created_at, input_usd, output_usd, source, created_by) values
      ('openai', 'gift', ${new Date(now.getTime() - DAY_MS)}, ${new Date(now.getTime() - DAY_MS)}, '0', '0', 'manual', 'staff'),
      ('openai', 'typo', ${new Date(now.getTime() - DAY_MS)}, ${new Date(now.getTime() - DAY_MS)}, '0', '0', 'manual', 'staff')`;
    const listing = {
      ...gateway,
      listModels: async (keyIds?: string[]): Promise<GatewayModel[]> => [
        ...(await gateway.listModels(keyIds)),
        { name: "gift", provider: "openai", created: 2 } as GatewayModel,
        { name: "typo", provider: "openai", created: 3 } as GatewayModel,
      ],
    } as GatewayClient;

    models.clearModelCache();
    const { data } = await models.listPublicModels(listing, now.getTime());
    const byId = new Map(data.map((m) => [m.id, m]));
    expect(byId.get("openai/gift")?.is_free).toBe(true);
    expect(byId.get("openai/gpt-page")?.is_free).toBe(false);
    // a price of 0 without the mark is a typo: not offered, as the credits plugin refuses it
    expect(byId.has("openai/typo")).toBe(false);

    await sql`update catalog_settings set is_free_models_enabled = false`;
    models.clearModelCache();
    const off = await models.listPublicModels(listing, now.getTime());
    expect(off.data.map((m) => m.id)).not.toContain("openai/gift");
    await sql`update catalog_settings set is_free_models_enabled = true`;
    models.clearModelCache();
  });

  // last: its listing stays in the audio and video caches
  it("serves a speech, transcription or video model's page with its own rates, a video's options, and no token price", async () => {
    await sql`insert into catalog_model (id, name, status, description, input_modalities, output_modalities, retires_on) values
      ('openai/tts-page', 'TTS Page', 'published', 'Speaks.', ${["text"]}, ${["audio"]}, '2027-01-06'),
      ('gemini/omni-page', 'Omni Page', 'published', '', ${["text"]}, ${["video"]}, null)`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model, video_durations, video_sizes) values
      ('openai/tts-page', 'openai', 'tts-page', null, null),
      ('gemini/omni-page', 'gemini', 'omni-page', ${[4, 8]}, ${["1280x720"]})`;
    await sql`insert into model_price (provider, model, effective_from, created_at, other_rates, source, created_by) values
      ('openai', 'tts-page', ${new Date(now.getTime() - DAY_MS)}, ${new Date(now.getTime() - DAY_MS)}, ${sql.json({ input_cost_per_character: "0.000015" })}, 'manual', 'staff'),
      ('gemini', 'omni-page', ${new Date(now.getTime() - DAY_MS)}, ${new Date(now.getTime() - DAY_MS)}, ${sql.json({ output_cost_per_video_per_second_720p: "0.1" })}, 'manual', 'staff')`;
    const listing = {
      ...gateway,
      listModels: async (keyIds?: string[]): Promise<GatewayModel[]> => [
        ...(await gateway.listModels(keyIds)),
        { name: "tts-page", provider: "openai", created: 5 } as GatewayModel,
        { name: "omni-page", provider: "gemini" } as GatewayModel,
      ],
    } as GatewayClient;
    // past the caches of the lists read above
    const later = new Date(now.getTime() + 120_000);

    const speech = await page.getModelPage("openai/tts-page", {
      now: later,
      gateway: listing,
    });
    const rate = Number(speech?.model.usd_to_sar_rate);
    expect(speech?.model).toMatchObject({
      id: "openai/tts-page",
      name: "TTS Page",
      description: "Speaks.",
      created: 5,
      context_length: null,
      architecture: {
        input_modalities: ["text"],
        output_modalities: ["audio"],
      },
      expiration_date: "2027-01-06",
    });
    expect(speech?.media).toMatchObject({
      kind: "speech",
      rates: [{ rate: "input_character", variant: null, usd: 15 }],
      durations: [],
      sizes: [],
    });
    expect(speech?.media?.rates[0]?.sar).toBeCloseTo(15 * rate, 6);
    expect(speech?.providers.map((p) => p.id)).toEqual(["openai"]);

    const video = await page.getModelPage("gemini/omni-page", {
      now: later,
      gateway: listing,
    });
    expect(video?.media).toMatchObject({
      kind: "video",
      rates: [{ rate: "video_second", variant: "720p", usd: 0.1 }],
      durations: [4, 8],
      sizes: ["1280x720"],
    });
    // a model of the general list has no rates of its own
    expect(
      (
        await page.getModelPage("openai/gpt-page", {
          now: later,
          gateway: listing,
        })
      )?.media,
    ).toBeNull();
  });
});
