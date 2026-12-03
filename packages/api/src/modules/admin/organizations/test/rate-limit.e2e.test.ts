import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import type postgres from "postgres";

// Rate limits against the real gateway with its credits plugin (ADR 0022): a
// request is counted as it arrives, so a burst sent at once stops at the limit
// while the provider is still answering the first ones. The gateway's own rate
// limit counted a request once it was answered and let such a burst through
// (ten of ten against a limit of two, 2026-11-30).
// Skips without DATABASE_URL and GATEWAY_E2E_BINARY.
const adminUrl = process.env.DATABASE_URL;
const binary = process.env.GATEWAY_E2E_BINARY;
const ADMIN_USER = "control-plane";
const ADMIN_PASSWORD = "e2e-gateway-admin-password";
const SAR = 1_000_000;
const PROVIDER = "acme";
const MODEL = "acme-chat";

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });

/** Waits for the start of a second, far enough from the end of the minute for a test to fit in it. */
const startOfASecond = async () => {
  const untilMinuteEnds = 60_000 - (Date.now() % 60_000);
  if (untilMinuteEnds < 15_000) {
    await new Promise((done) => setTimeout(done, untilMinuteEnds));
  }
  await new Promise((done) =>
    setTimeout(done, 1000 - (Date.now() % 1000) + 30),
  );
};

describe.skipIf(!adminUrl || !binary)("rate limits on the real gateway", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let upstream: Server;
  let gateway: ChildProcess;
  let url = "";
  let key = "";
  let definitions: typeof import("../../../providers/model-definitions");
  let prices: typeof import("../../../model-prices/prices");
  let push: typeof import("../../../model-prices/push");
  let ledger: typeof import("../../../credits/ledger");
  let plans: typeof import("../../../plans/plans");
  let rateLimit: typeof import("../rate-limit");
  let getGateway: typeof import("@workspace/gateway-client/server").getGateway;

  /** The balance once no hold is open: the request is settled. */
  const settledBalance = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const balance = await ledger.getBalance("org_custom");
      if (balance.held === 0) {
        return balance.balance;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error("the hold was never settled");
  };

  beforeAll(async () => {
    const { createTestDatabase, publishCatalogModel } =
      await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    await publishCatalogModel(database.url, PROVIDER, MODEL);

    // an OpenAI-compatible provider: it lists one model and answers chat with usage
    upstream = createServer((request, response) => {
      response.setHeader("Content-Type", "application/json");
      request.resume();
      if (!request.url?.endsWith("/chat/completions")) {
        response.end(
          JSON.stringify({
            object: "list",
            data: [{ id: MODEL, object: "model" }],
          }),
        );
        return;
      }
      setTimeout(
        () =>
          response.end(
            JSON.stringify({
              id: "c1",
              object: "chat.completion",
              created: 1,
              model: MODEL,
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
          ),
        700,
      );
    });
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
    const address = upstream.address();
    const upstreamPort =
      typeof address === "object" && address ? address.port : 0;

    const ledgerUrl = new URL(database.url);
    ledgerUrl.searchParams.set("options", "-c role=gateway_ledger");
    const pricing = resolve(
      __dirname,
      "../../../../../../../apps/gateway/examples/configs/withlocalpricingfiles",
    );
    const appDir = mkdtempSync(join(tmpdir(), "rate-limit-e2e-"));
    writeFileSync(
      join(appDir, "config.json"),
      JSON.stringify({
        client: { enforce_auth_on_inference: true },
        auth_config: {
          admin_username: ADMIN_USER,
          admin_password: ADMIN_PASSWORD,
          is_enabled: true,
        },
        // The provider is in the file because its address is this machine: staff
        // cannot add a private address, and the file is how a test may.
        providers: {
          [PROVIDER]: {
            keys: [
              { name: "acme-key", value: "sk-mock", models: ["*"], weight: 1 },
            ],
            network_config: {
              base_url: `http://127.0.0.1:${upstreamPort}`,
              allow_private_network: true,
              max_retries: 0,
            },
            custom_provider_config: { base_provider_type: "openai" },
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
    url = `http://127.0.0.1:${port}`;
    gateway = spawn(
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
    for (let attempt = 0; attempt < 300; attempt++) {
      const isUp = await fetch(`${url}/health`).then(
        (response) => response.ok,
        () => false,
      );
      if (isUp) {
        break;
      }
      await new Promise((done) => setTimeout(done, 300));
    }
    process.env.DATABASE_URL = database.url;
    process.env.GATEWAY_URL = url;
    process.env.GATEWAY_ADMIN_USERNAME = ADMIN_USER;
    process.env.GATEWAY_ADMIN_PASSWORD = ADMIN_PASSWORD;
    process.env.SKIP_ENV_VALIDATION = "1";

    sql = (await import("postgres")).default(database.url, { max: 2 });
    definitions = await import("../../../providers/model-definitions");
    prices = await import("../../../model-prices/prices");
    push = await import("../../../model-prices/push");
    ledger = await import("../../../credits/ledger");
    plans = await import("../../../plans/plans");
    rateLimit = await import("../rate-limit");
    ({ getGateway } = await import("@workspace/gateway-client/server"));
    const keys = await import("../../../keys/keys");

    await sql`insert into organization (id, name, slug, created_at) values ('org_custom', 'Custom', 'custom', now())`;
    await ledger.applyEntry({
      organizationId: "org_custom",
      amount: SAR,
      kind: "adjustment",
      idempotencyKey: "custom-credit",
    });
    ({ key } = await keys.createKey({
      organizationId: "org_custom",
      userId: "user_custom",
      name: "custom",
    }));
  }, 120_000);

  afterAll(async () => {
    gateway?.kill();
    await new Promise<void>((done) => upstream?.close(() => done()));
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql?.end();
    await database?.drop();
  });

  /** One request's status and, when refused, why and for how long. */
  const send = async () => {
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: `${PROVIDER}/${MODEL}`,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    const body = (await response.json()) as {
      error?: { metadata?: Record<string, unknown> };
    };
    return {
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      metadata: body.error?.metadata,
    };
  };

  const planLimits = (limits: {
    requestsPerSecond: number | null;
    requestsPerMinute: number | null;
    tokensPerMinute: number | null;
  }) =>
    plans.updatePlan({
      planId: "standard",
      name: "Standard",
      description: "",
      features: {
        dataPolicy: true,
        workspaces: true,
        workspaceBudgets: true,
        memberBudgets: true,
        keyLimits: true,
        managementKeys: true,
        advancedNotifications: true,
        guardrails: true,
      },
      topupFeeBps: null,
      topupFeeMinMicroSar: null,
      maxWorkspaces: null,
      ...limits,
      staffId: "staff",
    });

  it("a new account is stopped at its plan's limit by a burst sent at once", async () => {
    await definitions.defineProviderModel(PROVIDER, {
      model: MODEL,
      mode: "chat",
      contextLength: 8000,
      maxInputTokens: 8000,
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      outputModalities: ["text"],
    });
    await prices.createPriceVersion({
      staffId: "staff",
      source: "manual",
      provider: PROVIDER,
      model: MODEL,
      providerKeyId: null,
      rates: {
        inputUsd: "0.000001",
        outputUsd: "0.000002",
        cacheReadUsd: null,
        cacheWriteUsd: null,
        cacheWrite1hUsd: null,
        otherRates: {},
      },
    } as Parameters<typeof prices.createPriceVersion>[0]);
    await push.syncModelPrices(getGateway());
    // the account has no limits of its own: nobody set anything for it
    expect(
      (await rateLimit.getOrganizationRateLimit("org_custom")).own,
    ).toBeNull();
    await planLimits({
      requestsPerSecond: 3,
      requestsPerMinute: null,
      tokensPerMinute: null,
    });

    await startOfASecond();
    // the provider takes 700 ms: all ten are in flight together
    const burst = await Promise.all(Array.from({ length: 10 }, send));
    expect(burst.filter((answer) => answer.status === 200)).toHaveLength(3);
    const refused = burst.filter((answer) => answer.status === 429);
    expect(refused).toHaveLength(7);
    expect(refused[0]?.retryAfter).toBe("1");
    expect(refused[0]?.metadata).toMatchObject({
      limit_source: "rate_limit",
      reason: "request_limit_reached",
      limit_kind: "requests",
      limit: 3,
      window: "1s",
      retry_after_seconds: 1,
    });
    // a refused request held nothing and cost nothing
    expect(await settledBalance()).toBeGreaterThan(0);
    const [charged] = await sql<{ n: string }[]>`
      select count(*) as n from credit_ledger_entry where organization_id = 'org_custom' and kind = 'usage'`;
    expect(Number(charged?.n)).toBe(3);
  }, 60_000);

  it("a change to the plan, and the organization's own limits, apply to the next request", async () => {
    await startOfASecond();
    await planLimits({
      requestsPerSecond: null,
      requestsPerMinute: 1,
      tokensPerMinute: null,
    });
    // counted from the next request of this minute on, whatever came before the change
    const first = await send();
    const second = await send();
    expect([first.status, second.status]).toContain(429);
    const refused = first.status === 429 ? first : second;
    expect(refused.metadata).toMatchObject({
      reason: "request_limit_reached",
      limit: 1,
      window: "1m",
    });
    expect(Number(refused.retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(refused.retryAfter)).toBeLessThanOrEqual(60);

    // limits of its own replace the plan's: here, 1,000 tokens a minute and no request limit
    await rateLimit.setOrganizationRateLimit({
      organizationId: "org_custom",
      staffId: "staff",
      requestsPerSecond: null,
      requestsPerMinute: null,
      tokensPerMinute: 1000,
    });
    const tokensBefore = async () => {
      const [row] = await sql<{ tokens: string }[]>`
        select minute_tokens as tokens from rate_limit_usage where organization_id = 'org_custom'`;
      return Number(row?.tokens ?? 0);
    };
    // the minute's answers so far may already be past 1,000 tokens (1,500 each)
    if ((await tokensBefore()) < 1000) {
      expect((await send()).status).toBe(200);
      for (
        let attempt = 0;
        attempt < 50 && (await tokensBefore()) < 1000;
        attempt++
      ) {
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    const overTokens = await send();
    expect(overTokens.status).toBe(429);
    expect(overTokens.metadata).toMatchObject({
      limit_source: "rate_limit",
      reason: "token_limit_reached",
      limit_kind: "tokens",
      limit: 1000,
      window: "1m",
    });

    // back on the plan, with the plan's limits lifted: nothing stops it
    await rateLimit.removeOrganizationRateLimit("org_custom");
    await planLimits({
      requestsPerSecond: null,
      requestsPerMinute: null,
      tokensPerMinute: null,
    });
    expect((await send()).status).toBe(200);
    await settledBalance();
  }, 90_000);
});
