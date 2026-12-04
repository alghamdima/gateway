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

// A provider of our own, from nothing to a charged request, against the real
// gateway with its credits plugin (ADR 0021, step 3). The gateway refuses a
// model with no datasheet row as unpriced whatever price it was given; a
// definition makes it chargeable, and the price stays in our table.
// Skips without DATABASE_URL and GATEWAY_E2E_BINARY.
const adminUrl = process.env.DATABASE_URL;
const binary = process.env.GATEWAY_E2E_BINARY;
const ADMIN_USER = "control-plane";
const ADMIN_PASSWORD = "e2e-gateway-admin-password";
const SAR = 1_000_000;
const PROVIDER = "acme";
const MODEL = "acme-chat";
/** A model that is published and defined but never given a price. */
const UNPRICED = "acme-unpriced";

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });

describe.skipIf(!adminUrl || !binary)("a provider of our own", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let upstream: Server;
  let gateway: ChildProcess;
  let url = "";
  let key = "";
  let accounts: typeof import("../accounts");
  let definitions: typeof import("../model-definitions");
  let readiness: typeof import("../readiness");
  let prices: typeof import("../../model-prices/prices");
  let push: typeof import("../../model-prices/push");
  let ledger: typeof import("../../credits/ledger");
  let getGateway: typeof import("@workspace/gateway-client/server").getGateway;

  const chat = async (model = MODEL) => {
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: `${PROVIDER}/${model}`,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    const body = (await response.json()) as {
      error?: { type?: string };
    };
    return { status: response.status, refusal: body.error?.type };
  };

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
    const { createTestDatabase, liftPlanRateLimits, publishCatalogModel } =
      await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    // these tests send faster than a plan allows; rate limits have their own tests
    await liftPlanRateLimits(database.url);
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
      "../../../../../../apps/gateway/examples/configs/withlocalpricingfiles",
    );
    const appDir = mkdtempSync(join(tmpdir(), "custom-provider-e2e-"));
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
    accounts = await import("../accounts");
    definitions = await import("../model-definitions");
    readiness = await import("../readiness");
    prices = await import("../../model-prices/prices");
    push = await import("../../model-prices/push");
    ledger = await import("../../credits/ledger");
    ({ getGateway } = await import("@workspace/gateway-client/server"));
    const keys = await import("../../keys/keys");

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

  /** Whether each readiness step of the provider is done, and which comes next. */
  const stepsDone = async () => {
    const provider = (await readiness.listProviderReadiness()).find(
      (candidate) => candidate.provider === PROVIDER,
    );
    return {
      next: provider?.next,
      ...Object.fromEntries(
        (provider?.steps ?? []).map((step) => [step.id, step.isDone]),
      ),
    };
  };

  it("is refused as unpriced until its model is defined, whatever price it has", async () => {
    expect(await definitions.listProviderModels(PROVIDER)).toEqual([
      expect.objectContaining({
        model: MODEL,
        state: "undefined",
        isListed: true,
      }),
    ]);
    expect(await chat()).toEqual({
      status: 400,
      refusal: "credits_unpriced_model",
    });

    // a price alone changes nothing, and the price check now says why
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
    const synced = await push.syncModelPrices(getGateway());
    expect(synced.pushed).toMatchObject({ pushed: 1, failed: 0 });
    expect(synced.check.drift).toContainEqual(
      expect.objectContaining({
        kind: "no_datasheet_row",
        provider: PROVIDER,
        model: MODEL,
      }),
    );
    expect(await chat()).toEqual({
      status: 400,
      refusal: "credits_unpriced_model",
    });
    // its readiness says the same: a working key, a price, a published model, and next a model to define
    expect(await stepsDone()).toMatchObject({
      key: true,
      terms: false,
      models: false,
      prices: true,
      published: true,
      next: "models",
    });
  });

  it("is listed, held, charged and settled once its model is defined", async () => {
    const { audit } = await definitions.defineProviderModel(PROVIDER, {
      model: MODEL,
      mode: "chat",
      contextLength: 8000,
      maxInputTokens: 8000,
      maxOutputTokens: 1000,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
    });
    expect(audit.before).toBeNull();

    expect(await definitions.listProviderModels(PROVIDER)).toEqual([
      expect.objectContaining({
        model: MODEL,
        state: "defined",
        mode: "chat",
        contextLength: 8000,
        maxOutputTokens: 1000,
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
      }),
    ]);

    // nothing it cannot serve without is left; its key's data terms are, for customers with a data policy
    expect(await stepsDone()).toMatchObject({
      models: true,
      prices: true,
      published: true,
      terms: false,
      next: null,
    });

    const before = await settledBalance();
    expect(await chat()).toEqual({ status: 200, refusal: undefined });
    const after = await settledBalance();
    // 1000 input and 500 output tokens at the price in our table, in SAR: something was charged
    expect(after).toBeLessThan(before);

    // the price check is clean, and a second sync neither drops the row nor the price
    const again = await push.syncModelPrices(getGateway());
    expect(again.check.drift).toEqual([]);
    expect(again.orphansDeleted).toBe(0);
    expect(await chat()).toEqual({ status: 200, refusal: undefined });
  });

  it("can be defined again, and loses its definition when staff remove it", async () => {
    const { audit } = await definitions.defineProviderModel(PROVIDER, {
      model: MODEL,
      mode: "chat",
      maxOutputTokens: 2000,
      inputModalities: ["text"],
      outputModalities: ["text"],
    });
    expect(audit.before).toEqual([
      expect.objectContaining({ maxOutputTokens: 1000 }),
    ]);
    expect(audit.after).toEqual([
      expect.objectContaining({
        maxOutputTokens: 2000,
        inputModalities: ["text"],
      }),
    ]);

    await definitions.removeProviderModelDefinition(PROVIDER, MODEL);
    expect(await definitions.listProviderModels(PROVIDER)).toEqual([
      expect.objectContaining({ model: MODEL, state: "undefined" }),
    ]);
    expect(await chat()).toEqual({
      status: 400,
      refusal: "credits_unpriced_model",
    });
  });

  it("is never served without a price: a definition is not a price", async () => {
    const { publishCatalogModel } = await import("@workspace/db/testing");
    await publishCatalogModel(database.url, PROVIDER, UNPRICED);
    await definitions.defineProviderModel(PROVIDER, {
      model: UNPRICED,
      mode: "chat",
      maxOutputTokens: 1000,
      inputModalities: ["text"],
      outputModalities: ["text"],
    });
    const before = await settledBalance();

    const answer = await chat(UNPRICED);

    expect(answer.status).not.toBe(200);
    expect(await settledBalance()).toBe(before);
  });

  it("is added by staff with how it ends a stream, and takes its definitions with it when deleted", async () => {
    await accounts.createProviderAccount({
      name: "beta",
      baseProvider: "openai",
      baseUrl: "https://example.com",
      stream: { sendsNoDoneMarker: true, usageComesLast: true },
    });
    const beta = (await accounts.listProviderAccounts()).find(
      (provider) => provider.name === "beta",
    );
    expect(beta).toMatchObject({
      baseProvider: "openai",
      baseUrl: "https://example.com",
      stream: { sendsNoDoneMarker: true, usageComesLast: true },
    });

    await definitions.defineProviderModel("beta", {
      model: "beta-large",
      mode: "chat",
      maxOutputTokens: 4096,
      inputModalities: ["text"],
      outputModalities: ["text"],
    });
    const datasheet = () => getGateway().listDatasheetEntries("beta");
    expect(await datasheet()).toHaveLength(1);
    await prices.createPriceVersion({
      staffId: "staff",
      provider: "beta",
      model: "beta-large",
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

    const removed = await accounts.deleteProviderAccount("beta", "staff");

    expect(removed).toEqual({
      keys: [],
      modelDefinitions: ["beta-large"],
      catalog: { endpoints: 0, removed: 0, hidden: 0 },
    });
    expect(await datasheet()).toEqual([]);
    // its price stays, as a provider's own price always does: the next sync
    // does not fail on it, and the check says the gateway no longer lists the model
    const after = await push.syncModelPrices(getGateway());
    expect(after.pushed.failed).toBe(0);
    expect(
      after.check.drift
        .filter((item) => item.provider === "beta")
        .map((item) => item.kind),
    ).toEqual(["not_in_catalog"]);
    expect(
      (await accounts.listProviderAccounts()).map((provider) => provider.name),
    ).not.toContain("beta");
  });
});
