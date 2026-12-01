import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { logoTypeOf } from "../../providers/logo";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayClient,
  GatewayModel,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// The provider pages (SPEC C10, docs/platform/plans/providers.md): staff's
// profile and logo, one model served by several providers, and the public
// list and page built from what is on offer. Real Postgres; skips without it.
const adminUrl = process.env.DATABASE_URL;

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
// the staff routes' middleware records the audit entry here
const audited = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@workspace/auth/server", () => ({
  auth: { api: { getSession: async () => null } },
  clientIp: () => null,
  recordStaffAction: async (entry: Record<string, unknown>) => {
    audited.push(entry);
  },
}));
vi.mock("@workspace/i18n", async () => {
  const z = await import("zod");
  return { getValidationLocale: () => z.locales.en };
});
vi.mock("@workspace/i18n/server", () => ({ getLocaleFromRequest: () => "en" }));

const jsonPost = (body: Record<string, unknown>) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]);

describe("a logo's type", () => {
  it("is read from the bytes: PNG, WebP or a plain SVG", () => {
    expect(logoTypeOf(PNG)).toBe("image/png");
    expect(
      logoTypeOf(Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ", "latin1")),
    ).toBe("image/webp");
    expect(
      logoTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBe("image/svg+xml");
  });

  it("refuses anything else, and an SVG that could run script", () => {
    expect(logoTypeOf(Buffer.from("GIF89a"))).toBeNull();
    expect(logoTypeOf(Buffer.from("<html><svg></svg></html>"))).toBeNull();
    expect(
      logoTypeOf(Buffer.from("<svg><script>alert(1)</script></svg>")),
    ).toBeNull();
    expect(logoTypeOf(Buffer.from('<svg onload="x()"></svg>'))).toBeNull();
    expect(
      logoTypeOf(Buffer.from('<svg><a href="javascript:x()"></a></svg>')),
    ).toBeNull();
  });
});

describe.skipIf(!adminUrl)("the provider pages", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let providers: typeof import("../providers");
  // the staff side of a provider (its profile and logo) is the providers module's
  let profiles: typeof import("../../providers");
  let models: typeof import("../models");
  let v1: typeof import("../../v1/models");
  const now = new Date();

  const gateway = {
    listProviderKeys: async () => [
      { id: "k1", name: "k1", provider: "openai", isEnabled: true },
      { id: "k2", name: "k2", provider: "azure", isEnabled: true },
    ],
    listModels: async (keyIds?: string[]): Promise<GatewayModel[]> =>
      (
        [
          ["openai", "gpt-a", "k1"],
          ["azure", "gpt-a", "k2"],
          ["openai", "gpt-hidden", "k1"],
        ] as const
      ).map(
        ([provider, name, key]) =>
          ({
            name,
            provider,
            created: 1,
            context_length: 1000,
            ...(keyIds?.includes(key) ? { accessible_by_keys: [key] } : {}),
          }) as GatewayModel,
      ),
  } as Partial<GatewayClient> as GatewayClient;

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    providers = await import("../providers");
    profiles = await import("../../providers");
    models = await import("../models");
    v1 = await import("../../v1/models");
    gatewayRef.current = gateway;

    // openai/gpt-a is published; azure's gpt-a arrived as a draft of its own; gpt-hidden is a draft
    await sql`insert into catalog_model (id, name, status) values
      ('openai/gpt-a', 'GPT A', 'published'), ('azure/gpt-a', 'gpt-a', 'draft'),
      ('openai/gpt-hidden', 'Hidden', 'draft')`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values
      ('openai/gpt-a', 'openai', 'gpt-a'), ('azure/gpt-a', 'azure', 'gpt-a'),
      ('openai/gpt-hidden', 'openai', 'gpt-hidden')`;
    const from = new Date(now.getTime() - 86_400_000);
    await sql`insert into model_price (provider, model, effective_from, created_at, input_usd, output_usd, source, created_by) values
      ('openai', 'gpt-a', ${from}, ${from}, '0.000002', '0.000008', 'manual', 'staff'),
      ('azure', 'gpt-a', ${from}, ${from}, '0.000001', '0.000004', 'manual', 'staff'),
      ('openai', 'gpt-hidden', ${from}, ${from}, '0.000001', '0.000001', 'manual', 'staff')`;
    // openai's key has recorded terms; azure's has none, so it is unknown
    await sql`insert into provider_endpoint (key_id, provider, region, retention_days, trains_on_data, agreement, source, verified_on, updated_by)
      values ('k1', 'openai', 'us', 0, false, 'direct', 'test', '2026-11-01', 'staff'),
             ('k-gone', 'azure', 'eu', 0, false, 'direct', 'test', '2026-11-01', 'staff')`;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("lists only providers with a published model, at first under their gateway names", async () => {
    v1.clearModelCache();
    const { providers: list } = await providers.listProviders({ now });
    expect(list.map((p) => p.id)).toEqual(["openai"]);
    expect(list[0]).toMatchObject({
      name: "openai",
      modelCount: 1,
      trainsOnData: false,
      retentionDays: 0,
      regions: ["us"],
      logoUrl: null,
      // traffic is not public: no figures
      dailyTokens: null,
      monthlyTokens: null,
    });
    expect(await providers.getProviderPage("azure", { now })).toBeUndefined();
  });

  it("attaches another provider's model to a model, and lists the model once", async () => {
    await expect(
      models.attachCatalogEndpoint({
        modelId: "openai/gpt-a",
        provider: "openai",
        providerModel: "gpt-hidden",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "admin:catalog.models.error.providerAlreadyServes",
    });
    const attached = await models.attachCatalogEndpoint({
      modelId: "openai/gpt-a",
      provider: "azure",
      providerModel: "gpt-a",
      staffId: "staff",
    });
    expect(attached.endpoints).toEqual(["azure/gpt-a", "openai/gpt-a"]);
    // the draft it came from had nothing left: it is gone, its history stays
    expect(
      await sql`select id from catalog_model where id = 'azure/gpt-a'`,
    ).toHaveLength(0);
    const history =
      await sql`select model_id, after from catalog_model_change order by id`;
    expect(history.map((h) => h.model_id)).toEqual([
      "openai/gpt-a",
      "azure/gpt-a",
    ]);

    v1.clearModelCache();
    const { data } = await v1.listPublicModels(gateway, now.getTime());
    const listed = data.filter((m) => m.id === "openai/gpt-a");
    // once, at the price of the provider its id names
    expect(listed).toHaveLength(1);
    expect(listed[0]?.pricing.prompt).toBe("0.000002");
  });

  it("shows each provider with its own price, and unknown terms as the worst case", async () => {
    v1.clearModelCache();
    const { providers: list } = await providers.listProviders({ now });
    expect(list.map((p) => p.id).sort()).toEqual(["azure", "openai"]);
    // azure's live key k2 has no recorded terms; k-gone's row is not a live key
    expect(list.find((p) => p.id === "azure")).toMatchObject({
      trainsOnData: null,
      retentionDays: null,
    });
    const azure = await providers.getProviderPage("azure", { now });
    expect(azure?.models).toEqual([
      expect.objectContaining({
        id: "openai/gpt-a",
        pricing: expect.objectContaining({ inputUsd: 1, outputUsd: 4 }),
      }),
    ]);
    expect(azure?.chart).toBeNull();
  });

  it("counts tokens by provider once traffic is public", async () => {
    const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
    const empty = Array.from({ length: 64 }, () => 0);
    await sql`insert into model_endpoint_stat_hourly (hour, provider, model, provider_key_id, service_tier,
        attempts, succeeded, streamed, prompt_tokens, completion_tokens, reasoning_tokens, cached_read_tokens,
        input_cost_usd, output_cost_usd, cost_usd, latency_ms, time_to_first_token_ms, throughput,
        tool_calls_checked, tool_calls_invalid, structured_checked, structured_invalid)
      values (${hour}, 'azure', 'gpt-a', 'k2', '', 3, 3, 0, 100, 50, 0, 0, 0, 0, 0,
        ${empty}, ${empty}, ${empty}, 0, 0, 0, 0)`;
    await sql`update catalog_settings set is_traffic_public = true`;
    v1.clearModelCache();
    const azure = await providers.getProviderPage("azure", { now });
    expect(azure).toMatchObject({ dailyTokens: 150, monthlyTokens: 150 });
    expect(azure?.chart).toHaveLength(providers.PROVIDER_PAGE_DAYS);
    expect(azure?.chart?.at(-1)?.tokens).toBe(150);
  });

  it("keeps staff's profile with its history, and the logo by its hash", async () => {
    await profiles.saveProviderProfile({
      id: "azure",
      staffId: "staff",
      displayName: "Microsoft Azure",
      description: "",
      headquarters: "US",
      termsUrl: "https://azure.microsoft.com/terms",
      privacyUrl: null,
      acceptsByok: true,
    });
    const logo = await profiles.setProviderLogo({
      id: "azure",
      staffId: "staff",
      data: PNG.toString("base64"),
    });
    expect(logo.after.logoHash).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      profiles.setProviderLogo({
        id: "azure",
        staffId: "staff",
        data: Buffer.from("GIF89a").toString("base64"),
      }),
    ).rejects.toMatchObject({
      code: "admin:providers.profile.error.logoType",
    });

    const profile = await profiles.getProviderProfile("azure");
    expect(profile).toMatchObject({
      displayName: "Microsoft Azure",
      hasProfile: true,
    });
    expect(profile.changes).toHaveLength(2);
    expect(profile.changes[1]?.before).toBeNull();
    expect(JSON.stringify(profile.changes)).not.toContain(
      PNG.toString("base64"),
    );

    const { catalogRouter } = await import("../router");
    const response = await catalogRouter.request("/providers/azure/logo");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain(
      "sandbox",
    );
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);

    v1.clearModelCache();
    const { providers: list } = await providers.listProviders({ now });
    expect(list.find((p) => p.id === "azure")).toMatchObject({
      name: "Microsoft Azure",
      headquarters: "US",
      logoUrl: expect.stringMatching(
        /^\/api\/catalog\/providers\/azure\/logo\?v=/,
      ),
    });

    await profiles.removeProviderLogo({ id: "azure", staffId: "staff" });
    expect(await profiles.getProviderLogo("azure")).toBeUndefined();
  });

  it("detaches a provider's model back to a draft of its own", async () => {
    await expect(
      models.detachCatalogEndpoint({
        provider: "openai",
        providerModel: "gpt-hidden",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({
      code: "admin:catalog.models.error.onlyEndpoint",
    });
    const detached = await models.detachCatalogEndpoint({
      provider: "azure",
      providerModel: "gpt-a",
      staffId: "staff",
    });
    expect(detached).toMatchObject({
      modelId: "azure/gpt-a",
      from: "openai/gpt-a",
      before: {
        "openai/gpt-a": ["azure/gpt-a", "openai/gpt-a"],
        "azure/gpt-a": [],
      },
      after: {
        "openai/gpt-a": ["openai/gpt-a"],
        "azure/gpt-a": ["azure/gpt-a"],
      },
    });
    const [draft] =
      await sql`select status from catalog_model where id = 'azure/gpt-a'`;
    expect(draft?.status).toBe("draft");
  });

  it("attaches and detaches through the staff routes, behind the access check and audited", async () => {
    const { Hono } = await import("hono");
    const { HttpException } = await import("@workspace/shared/utils");
    const { enforceStaffAccess } =
      await import("../../admin/access-middleware");
    const { catalogModelsAdminRouter } = await import("../admin-router");
    const as = (role: string) =>
      new Hono<{ Variables: { user: import("@workspace/auth").User } }>()
        .use(async (c, next) => {
          c.set("user", {
            id: `staff_${role}`,
            name: "Staff",
            email: `${role}@example.com`,
            emailVerified: true,
            banned: false,
            isAnonymous: false,
            twoFactorEnabled: true,
            role,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          await next();
        })
        .use("/api/admin/*", enforceStaffAccess)
        .route("/api/admin/catalog/models", catalogModelsAdminRouter)
        .onError((error) =>
          Response.json(
            { message: error.message },
            { status: error instanceof HttpException ? error.status : 500 },
          ),
        );
    const attach = jsonPost({
      modelId: "openai/gpt-a",
      provider: "azure",
      providerModel: "gpt-a",
    });

    // support may read prices, not change them
    expect(
      (
        await as("support").request(
          "/api/admin/catalog/models/endpoints/attach",
          attach,
        )
      ).status,
    ).toBe(403);
    const attached = await as("finance").request(
      "/api/admin/catalog/models/endpoints/attach",
      attach,
    );
    expect(attached.status).toBe(200);
    expect(await attached.json()).toMatchObject({
      modelId: "openai/gpt-a",
      endpoints: ["azure/gpt-a", "openai/gpt-a"],
    });
    const detached = await as("finance").request(
      "/api/admin/catalog/models/endpoints/detach",
      jsonPost({ provider: "azure", providerModel: "gpt-a" }),
    );
    expect(detached.status).toBe(200);

    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({
      action: "catalog.model-endpoint",
      details: {
        before: {
          "openai/gpt-a": ["openai/gpt-a"],
          "azure/gpt-a": ["azure/gpt-a"],
        },
        after: {
          "openai/gpt-a": ["azure/gpt-a", "openai/gpt-a"],
          "azure/gpt-a": [],
        },
      },
    });

    // the most tokens of one image (C8): staff who set prices set it, by quality, and it is audited
    const path = "/api/admin/catalog/models/endpoints/image-tokens";
    const imageTokens = (values: Record<string, number | null>) =>
      jsonPost({ provider: "openai", providerModel: "gpt-a", ...values });
    expect(
      (
        await as("support").request(
          path,
          imageTokens({ imageOutputTokensMax: 20000 }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await as("finance").request(
          path,
          imageTokens({ imageOutputTokensMax: 0 }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await as("finance").request(
          path,
          imageTokens({
            imageOutputTokensMax: 20000,
            imageOutputTokensLow: 2500,
            imageOutputTokensMedium: 5000,
          }),
        )
      ).status,
    ).toBe(200);
    const { getCatalogModel } = await import("../models");
    const model = await getCatalogModel("openai/gpt-a");
    expect(model.endpoints).toContainEqual({
      provider: "openai",
      providerModel: "gpt-a",
      imageOutputTokensMax: 20000,
      imageOutputTokensLow: 2500,
      imageOutputTokensMedium: 5000,
      imageInputTokensMax: null,
      speechOutputTokensPer1kChars: null,
      speechSecondsPer1kChars: null,
      transcriptionAudioTokensPerMinute: null,
      transcriptionOutputTokensPerMinute: null,
      videoDurations: null,
      videoSizes: null,
    });
    expect(model.changes[0]).toMatchObject({
      after: {
        imageOutputTokens: {
          "openai/gpt-a": {
            imageOutputTokensMax: 20000,
            imageOutputTokensLow: 2500,
            imageOutputTokensMedium: 5000,
          },
        },
      },
    });
    // the low and medium figures may be left out: they are cleared
    expect(
      (
        await as("finance").request(
          path,
          imageTokens({ imageOutputTokensMax: null }),
        )
      ).status,
    ).toBe(200);
    expect(audited.at(-1)).toMatchObject({
      action: "catalog.model-endpoint",
      details: {
        before: {
          imageOutputTokens: { "openai/gpt-a": { imageOutputTokensLow: 2500 } },
        },
        after: {
          imageOutputTokens: {
            "openai/gpt-a": {
              imageOutputTokensMax: null,
              imageOutputTokensLow: null,
              imageOutputTokensMedium: null,
              imageInputTokensMax: null,
            },
          },
        },
      },
    });

    // the most output audio per 1,000 characters, for speech priced by its output (C8)
    const speechPath = "/api/admin/catalog/models/endpoints/speech-figures";
    const figures = jsonPost({
      provider: "openai",
      providerModel: "gpt-a",
      speechOutputTokensPer1kChars: 2000,
      speechSecondsPer1kChars: null,
    });
    expect((await as("support").request(speechPath, figures)).status).toBe(403);
    expect((await as("finance").request(speechPath, figures)).status).toBe(200);
    expect(audited.at(-1)).toMatchObject({
      action: "catalog.model-endpoint",
      details: {
        after: {
          speechFigures: {
            "openai/gpt-a": {
              speechOutputTokensPer1kChars: 2000,
              speechSecondsPer1kChars: null,
            },
          },
        },
      },
    });

    // the most tokens a minute of audio makes, for transcription priced by tokens (C8)
    const transcriptionPath =
      "/api/admin/catalog/models/endpoints/transcription-figures";
    const perMinute = jsonPost({
      provider: "openai",
      providerModel: "gpt-a",
      transcriptionAudioTokensPerMinute: 600,
      transcriptionOutputTokensPerMinute: 300,
    });
    expect(
      (await as("support").request(transcriptionPath, perMinute)).status,
    ).toBe(403);
    expect(
      (await as("finance").request(transcriptionPath, perMinute)).status,
    ).toBe(200);
    expect(audited.at(-1)).toMatchObject({
      action: "catalog.model-endpoint",
      details: {
        after: {
          transcriptionFigures: {
            "openai/gpt-a": {
              transcriptionAudioTokensPerMinute: 600,
              transcriptionOutputTokensPerMinute: 300,
            },
          },
        },
      },
    });
  });
});
