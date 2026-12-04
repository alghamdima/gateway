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

// What a customer receives of our account with a provider: nothing. The real
// gateway, in front of an OpenAI-compatible provider that answers the way
// OpenAI and Anthropic do, with the account's organization and project, its
// rate limits and its request id in the headers, and an empty balance
// reported as a 400 (Anthropic's wording, captured 2026-11-30). Before this
// change a customer received all of it, in the headers and in the body.
// Skips without DATABASE_URL and GATEWAY_E2E_BINARY.
const adminUrl = process.env.DATABASE_URL;
const binary = process.env.GATEWAY_E2E_BINARY;
const ADMIN_USER = "control-plane";
const ADMIN_PASSWORD = "e2e-gateway-admin-password";
const SAR = 1_000_000;
const PROVIDER = "acme";
const MODEL = "acme-chat";
/** A model whose provider says the platform's account has no credit left. */
const BROKE = "acme-broke";
/** An image model, priced per image (C8). */
const IMAGE = "acme-image";
/** A speech model, priced per character (C8). */
const SPEECH = "acme-speech";
/** A transcription model, priced by the second of audio (C8). */
const TRANSCRIBE = "acme-transcribe";
/** A provider of Cohere's kind, for rerank (C8), and its model. */
const RANK_PROVIDER = "acmerank";
const RANK = "acme-rerank";

/** The headers a provider answers with about the account that called it. */
const ACCOUNT_HEADERS: Record<string, string> = {
  "openai-organization": "org-platform-secret",
  "openai-project": "proj_platform_secret",
  "anthropic-organization-id": "11111111-2222-3333-4444-555555555555",
  "anthropic-workspace-id": "wrkspc_platform_secret",
  "x-ratelimit-limit-requests": "731001",
  "x-ratelimit-remaining-requests": "730999",
  "x-ratelimit-reset-requests": "13.25s",
  "anthropic-ratelimit-tokens-remaining": "1999017",
  "x-request-id": "req_upstream_secret",
  "request-id": "req_upstream_secret",
  "cf-ray": "upstream-ray",
};

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });

const answer = (stream: boolean) =>
  stream
    ? [
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta: { role: "assistant", content: "hello" }, finish_reason: null }] })}`,
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}`,
        "data: [DONE]",
        "",
      ].join("\n\n")
    : JSON.stringify({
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
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });

describe.skipIf(!adminUrl || !binary)(
  "what a customer receives of our provider account",
  () => {
    let database: TestDatabase;
    let sql: postgres.Sql;
    let upstream: Server;
    let gateway: ChildProcess;
    let url = "";
    let key = "";
    let definitions: typeof import("../model-definitions");
    let prices: typeof import("../../model-prices/prices");
    let push: typeof import("../../model-prices/push");
    let ledger: typeof import("../../credits/ledger");
    let getGateway: typeof import("@workspace/gateway-client/server").getGateway;

    beforeAll(async () => {
      const { createTestDatabase, liftPlanRateLimits, publishCatalogModel } =
        await import("@workspace/db/testing");
      database = await createTestDatabase(adminUrl ?? "");
      await liftPlanRateLimits(database.url);
      await publishCatalogModel(database.url, PROVIDER, MODEL);
      await publishCatalogModel(database.url, PROVIDER, BROKE);
      await publishCatalogModel(database.url, PROVIDER, IMAGE);
      // its input is priced by tokens: an edit's reference images need the staff's figure (C8),
      // set before the gateway starts, which reads it with the published models
      const early = (await import("postgres")).default(database.url, {
        max: 1,
      });
      await early`update catalog_model_endpoint set image_input_tokens_max = 2500 where provider_model = ${IMAGE}`;
      await early.end();
      await publishCatalogModel(database.url, PROVIDER, SPEECH);
      await publishCatalogModel(database.url, PROVIDER, TRANSCRIBE);
      await publishCatalogModel(database.url, RANK_PROVIDER, RANK);

      upstream = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
          for (const [name, value] of Object.entries(ACCOUNT_HEADERS)) {
            response.setHeader(name, value);
          }
          // Cohere's kind: its model list and its rerank
          if (request.headers.authorization?.includes("sk-mock-rank")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              request.url?.endsWith("/v2/rerank")
                ? JSON.stringify({
                    id: "rr-1",
                    results: [{ index: 0, relevance_score: 0.9 }],
                    meta: { billed_units: { search_units: 1 } },
                  })
                : JSON.stringify({
                    models: [{ name: RANK, endpoints: ["rerank"] }],
                  }),
            );
            return;
          }
          // the Responses API, which the Anthropic Messages route converts to (C8)
          if (request.url?.endsWith("/responses")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                id: "resp-1",
                object: "response",
                created_at: 1,
                status: "completed",
                model: MODEL,
                output: [
                  {
                    type: "message",
                    id: "msg-1",
                    role: "assistant",
                    status: "completed",
                    content: [
                      { type: "output_text", text: "hello", annotations: [] },
                    ],
                  },
                ],
                usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
              }),
            );
            return;
          }
          if (request.url?.endsWith("/audio/transcriptions")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                text: "acme heard this",
                usage: { type: "duration", seconds: 2 },
              }),
            );
            return;
          }
          if (request.url?.endsWith("/audio/speech")) {
            response.setHeader("Content-Type", "audio/mpeg");
            response.end("ID3-acme-audio");
            return;
          }
          if (request.url?.endsWith("/images/edits")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                created: 1,
                data: [{ b64_json: "ZWRpdGVk" }],
                usage: {
                  input_tokens: 5,
                  output_tokens: 100,
                  total_tokens: 105,
                },
              }),
            );
            return;
          }
          if (request.url?.endsWith("/images/generations")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                created: 1,
                data: [{ b64_json: "aGVsbG8=" }],
                usage: {
                  input_tokens: 5,
                  output_tokens: 100,
                  total_tokens: 105,
                },
              }),
            );
            return;
          }
          if (!request.url?.endsWith("/chat/completions")) {
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                object: "list",
                data: [
                  { id: MODEL, object: "model" },
                  { id: BROKE, object: "model" },
                  { id: IMAGE, object: "model" },
                  { id: SPEECH, object: "model" },
                  { id: TRANSCRIBE, object: "model" },
                ],
              }),
            );
            return;
          }
          const sent = JSON.parse(body || "{}") as {
            model?: string;
            stream?: boolean;
          };
          if (sent.model === BROKE) {
            response.statusCode = 400;
            response.setHeader("Content-Type", "application/json");
            response.end(
              JSON.stringify({
                error: {
                  type: "invalid_request_error",
                  message:
                    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
                },
              }),
            );
            return;
          }
          response.setHeader(
            "Content-Type",
            sent.stream ? "text/event-stream" : "application/json",
          );
          response.end(answer(sent.stream === true));
        });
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
      const appDir = mkdtempSync(join(tmpdir(), "provider-account-e2e-"));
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
                {
                  name: "acme-key",
                  value: "sk-mock",
                  models: ["*"],
                  weight: 1,
                },
              ],
              network_config: {
                base_url: `http://127.0.0.1:${upstreamPort}`,
                allow_private_network: true,
                max_retries: 0,
              },
              custom_provider_config: { base_provider_type: "openai" },
            },
            [RANK_PROVIDER]: {
              keys: [
                {
                  name: "acme-rank-key",
                  value: "sk-mock-rank",
                  models: ["*"],
                  weight: 1,
                },
              ],
              network_config: {
                base_url: `http://127.0.0.1:${upstreamPort}`,
                allow_private_network: true,
                max_retries: 0,
              },
              custom_provider_config: { base_provider_type: "cohere" },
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
      definitions = await import("../model-definitions");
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
      for (const model of [MODEL, BROKE]) {
        await definitions.defineProviderModel(PROVIDER, {
          model,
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
          model,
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
      }
      await definitions.defineProviderModel(PROVIDER, {
        model: IMAGE,
        mode: "image_generation",
        contextLength: 8000,
        maxInputTokens: 8000,
        maxOutputTokens: 1000,
        inputModalities: ["text"],
        outputModalities: ["image"],
      });
      await prices.createPriceVersion({
        staffId: "staff",
        source: "manual",
        provider: PROVIDER,
        model: IMAGE,
        providerKeyId: null,
        isRemoved: false,
        note: "",
        rates: {
          inputUsd: "0.000001",
          outputUsd: null,
          cacheReadUsd: null,
          cacheWriteUsd: null,
          cacheWrite1hUsd: null,
          otherRates: { output_cost_per_image: "0.04" },
        },
      });
      await definitions.defineProviderModel(PROVIDER, {
        model: SPEECH,
        mode: "audio_speech",
        contextLength: 8000,
        maxInputTokens: 8000,
        maxOutputTokens: 1000,
        inputModalities: ["text"],
        outputModalities: ["audio"],
      });
      await prices.createPriceVersion({
        staffId: "staff",
        source: "manual",
        provider: PROVIDER,
        model: SPEECH,
        providerKeyId: null,
        isRemoved: false,
        note: "",
        rates: {
          inputUsd: null,
          outputUsd: null,
          cacheReadUsd: null,
          cacheWriteUsd: null,
          cacheWrite1hUsd: null,
          otherRates: { input_cost_per_character: "0.000015" },
        },
      });
      await definitions.defineProviderModel(PROVIDER, {
        model: TRANSCRIBE,
        mode: "audio_transcription",
        contextLength: 8000,
        maxInputTokens: 8000,
        maxOutputTokens: 1000,
        inputModalities: ["audio"],
        outputModalities: ["text"],
      });
      await prices.createPriceVersion({
        staffId: "staff",
        source: "manual",
        provider: PROVIDER,
        model: TRANSCRIBE,
        providerKeyId: null,
        isRemoved: false,
        note: "",
        rates: {
          inputUsd: null,
          outputUsd: null,
          cacheReadUsd: null,
          cacheWriteUsd: null,
          cacheWrite1hUsd: null,
          otherRates: { input_cost_per_second: "0.0001" },
        },
      });
      await definitions.defineProviderModel(RANK_PROVIDER, {
        model: RANK,
        mode: "rerank",
        contextLength: 4096,
        maxInputTokens: 4096,
        maxOutputTokens: 4096,
        inputModalities: ["text"],
        outputModalities: ["text"],
      });
      await prices.createPriceVersion({
        staffId: "staff",
        source: "manual",
        provider: RANK_PROVIDER,
        model: RANK,
        providerKeyId: null,
        isRemoved: false,
        note: "",
        rates: {
          inputUsd: null,
          outputUsd: null,
          cacheReadUsd: null,
          cacheWriteUsd: null,
          cacheWrite1hUsd: null,
          otherRates: { input_cost_per_query: "0.002" },
        },
      });
      await push.syncModelPrices(getGateway());
    }, 120_000);

    afterAll(async () => {
      gateway?.kill();
      await new Promise<void>((done) => upstream?.close(() => done()));
      const { db } = await import("@workspace/db/server");
      await db.$client.end();
      await sql?.end();
      await database?.drop();
    });

    const send = (model: string, stream = false) =>
      fetch(`${url}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${PROVIDER}/${model}`,
          stream,
          messages: [{ role: "user", content: "hi" }],
        }),
      });

    /** Every header and every byte of the body that names the provider account. */
    const leaks = (response: Response, body: string) => [
      ...[...response.headers.keys()].filter(
        (name) => name in ACCOUNT_HEADERS && name !== "x-request-id",
      ),
      ...Object.values(ACCOUNT_HEADERS).filter((value) => body.includes(value)),
      ...(response.headers.get("x-request-id") === "req_upstream_secret"
        ? ["x-request-id"]
        : []),
      ...["provider_response_headers", "acme-key", "routing-info-key"].filter(
        (word) => body.includes(word),
      ),
      ...[...response.headers.keys()].filter(
        (name) => name === "x-bifrost-routing-info-key",
      ),
    ];

    it("an answer carries no header, field or value of the provider account", async () => {
      const response = await send(MODEL);
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(leaks(response, body)).toEqual([]);
      // the request id a customer reads is the gateway's own, the one its record joins on
      expect(response.headers.get("x-request-id")).toBe(
        response.headers.get("x-bifrost-request-id"),
      );
    });

    const sendImage = (model: string) =>
      fetch(`${url}/v1/images/generations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${PROVIDER}/${model}`,
          prompt: "a cat",
        }),
      });

    it("an image edit answer carries none either (C8)", async () => {
      const response = await fetch(`${url}/v1/images/generations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${PROVIDER}/${IMAGE}`,
          prompt: "make it blue",
          input_references: [{ url: "data:image/png;base64,aGVsbG8=" }],
        }),
      });
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("ZWRpdGVk");
      expect(leaks(response, body)).toEqual([]);
    });

    it("an image answer carries none either (C8)", async () => {
      const response = await sendImage(IMAGE);
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("b64_json");
      expect(leaks(response, body)).toEqual([]);
    });

    it("a speech answer carries none either (C8)", async () => {
      const response = await fetch(`${url}/v1/audio/speech`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${PROVIDER}/${SPEECH}`,
          input: "hello",
          voice: "alloy",
        }),
      });
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toBe("ID3-acme-audio");
      expect(leaks(response, body)).toEqual([]);
    });

    it("a transcription answer carries none either (C8)", async () => {
      const form = new FormData();
      form.append("model", `${PROVIDER}/${TRANSCRIBE}`);
      form.append("file", new Blob([new Uint8Array(4000)]), "clip.mp3");
      const response = await fetch(`${url}/v1/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: form,
      });
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("acme heard this");
      expect(leaks(response, body)).toEqual([]);
    });

    it("an Anthropic Messages answer carries none either (C8)", async () => {
      const response = await fetch(`${url}/anthropic/v1/messages`, {
        method: "POST",
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${PROVIDER}/${MODEL}`,
          max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("hello");
      expect(leaks(response, body)).toEqual([]);
    });

    it("a rerank answer carries none either (C8)", async () => {
      const response = await fetch(`${url}/v1/rerank`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: `${RANK_PROVIDER}/${RANK}`,
          query: "which?",
          documents: ["a", "b"],
        }),
      });
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("relevance_score");
      expect(leaks(response, body)).toEqual([]);
    });

    it("a streamed answer carries none either", async () => {
      const response = await send(MODEL, true);
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("hello");
      expect(leaks(response, body)).toEqual([]);
    });

    it("an empty balance at the provider is the product's refusal, not the provider's words", async () => {
      const response = await send(BROKE);
      const body = await response.text();
      expect(response.status).toBe(503);
      expect(leaks(response, body)).toEqual([]);
      expect(body).not.toMatch(/credit balance|Plans & Billing|Anthropic/);
      expect(JSON.parse(body)).toMatchObject({
        error: {
          metadata: {
            limit_source: "provider",
            reason: "provider_unavailable",
          },
        },
      });
    });

    it("staff read the account's limits and refusals, which customers never see", async () => {
      const { listProviderLimits } = await import("../limits");
      await (await send(MODEL)).text();
      await (await send(BROKE)).text();

      const limits = await listProviderLimits(getGateway());
      expect(limits.windowMinutes).toBe(60);
      const key = limits.keys.find((entry) => entry.provider === PROVIDER);
      expect(key).toMatchObject({ keyName: "acme-key" });
      const model = key?.models.find((entry) => entry.model === MODEL);
      expect(model?.reportsLimits).toBe(true);
      expect(model?.limits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "requests",
            limit: 731001,
            remaining: 730999,
            lowestRemaining: 730999,
          }),
          expect.objectContaining({ name: "tokens", remaining: 1999017 }),
        ]),
      );
      // the empty balance, which no header reports, is counted against the key
      expect(key?.refusals).toEqual([
        expect.objectContaining({
          class: "quota",
          inWindow: expect.any(Number),
        }),
      ]);
      expect(key?.refusals[0]?.inWindow).toBeGreaterThanOrEqual(1);
    });
  },
);
