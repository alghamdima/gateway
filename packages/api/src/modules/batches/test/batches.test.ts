import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import { createBatchSchema } from "../../../schema/batches";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayClient,
  GatewayKeyAnswer,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// OpenRouter's Batch API on /api/v1/batches (C8): the gateway does the work with the customer's own
// key; this module keeps the record, answers in OpenRouter's shape and deletes what the provider
// keeps. The gateway here is a fake that answers as the real one does (proven through the binary
// in plugins/credits, TestEndToEnd_ABatchIsHeldThenChargedWhatItCost).
const adminUrl = process.env.DATABASE_URL;
const AUTH = "Bearer sk-lemru-test";

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** A gateway that answers batch calls from a script, and remembers them. */
const scriptedGateway = (
  answers: Record<string, GatewayKeyAnswer>,
  calls: Call[],
  deleted: string[] = [],
): GatewayClient =>
  fakeGatewayClient({
    listProviderKeys: async () => [],
    asKey: async (_authorization, method, path, body) => {
      calls.push({ method, path, body });
      const answer = answers[`${method} ${path.split("?")[0]}`];
      if (!answer) {
        throw new Error(`no scripted answer for ${method} ${path}`);
      }
      return answer;
    },
    deleteBatchJob: async (provider, batchId) => {
      deleted.push(`${provider}/${batchId}`);
      return true;
    },
  });

const providerBatch = (status: string, id = "batch_up_1") => ({
  id,
  object: "batch",
  endpoint: "/v1/chat/completions",
  status,
  created_at: 1,
  completed_at: status === "completed" ? 2 : undefined,
  request_counts: {
    total: 2,
    completed: status === "completed" ? 2 : 0,
    failed: 0,
  },
});

/** One finished result, as the gateway gives it. */
const result = (custom: string) => ({
  custom_id: custom,
  response: {
    status_code: 200,
    request_id: "r",
    body: {
      id: `chatcmpl-${custom}`,
      object: "chat.completion",
      model: "gpt-4o-mini",
      choices: [],
    },
  },
});

const chatRequest = (id: string) => ({
  custom_id: id,
  body: { max_tokens: 50, messages: [{ role: "user", content: "hi" }] },
});

describe("the batch create's shape (OpenRouter's)", () => {
  it("takes the requests inline, one model and one endpoint", () => {
    expect(
      createBatchSchema.safeParse({
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a")],
      }).success,
    ).toBe(true);
    for (const wrong of [
      {
        model: "gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a")],
      },
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/images",
        requests: [chatRequest("a")],
      },
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [],
      },
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        input_file_id: "file-1",
      },
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        completion_window: "7d",
        requests: [chatRequest("a")],
      },
    ]) {
      expect(createBatchSchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe.skipIf(!adminUrl)("batches (C8)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let batches: typeof import("../batches");
  let seq = 0;

  const organization = async (requireZeroRetention = false) => {
    const id = `org_batch_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, workspace_id)
      values (${`key_${id}`}, ${id}, 'u', 'k', ${`vk_${id}`}, ${`sk-${id}`}, ${`hash_${id}`},
              (select id from workspace where organization_id = ${id} and is_default))`;
    if (requireZeroRetention) {
      await sql`insert into organization_data_policy (organization_id, require_zero_retention, forbid_training, version, applied_version, updated_by)
        values (${id}, true, false, 1, 1, 'u')`;
    }
    return { id: `key_${id}`, organizationId: id, virtualKeyId: `vk_${id}` };
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    batches = await import("../batches");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("creates a batch with the caller's key, in the body its provider runs, and answers 202 with our id", async () => {
    const key = await organization();
    const calls: Call[] = [];
    const gateway = scriptedGateway(
      {
        "POST /v1/batches": {
          status: 200,
          body: providerBatch("validating"),
          requestId: "req_b1",
        },
      },
      calls,
    );
    const answer = await batches.createBatch(
      key,
      AUTH,
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a"), chatRequest("b")],
      },
      gateway,
      new Date("2026-12-01T10:00:00Z"),
    );
    expect(answer).toMatchObject({
      ok: true,
      status: 202,
      body: {
        object: "batch",
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        status: "validating",
        provider: "openai",
        request_counts: { total: 2, completed: 0, failed: 0 },
        usage: null,
      },
    });
    const body = answer.ok ? (answer.body as { id: string }) : { id: "" };
    expect(body.id).toMatch(/^batch-/);
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/v1/batches",
      body: {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        completion_window: "24h",
        requests: [
          {
            custom_id: "a",
            method: "POST",
            url: "/v1/chat/completions",
            body: chatRequest("a").body,
          },
          {
            custom_id: "b",
            method: "POST",
            url: "/v1/chat/completions",
            body: chatRequest("b").body,
          },
        ],
      },
    });
    const [row] =
      await sql`select provider_batch_id, request_id, keep_until from batch where id = ${body.id}`;
    expect(row).toMatchObject({
      provider_batch_id: "batch_up_1",
      request_id: "req_b1",
    });
    // kept 30 days by default (catalog_settings.batch_keep_days)
    expect(new Date(row?.keep_until as string).toISOString()).toBe(
      "2026-12-31T10:00:00.000Z",
    );
  });

  it("sends an Anthropic batch's requests as Messages params", async () => {
    const key = await organization();
    const calls: Call[] = [];
    await batches.createBatch(
      key,
      AUTH,
      {
        model: "anthropic/claude-haiku-5-5",
        endpoint: "/v1/messages",
        requests: [chatRequest("a")],
      },
      scriptedGateway(
        {
          "POST /v1/batches": {
            status: 200,
            body: { ...providerBatch("in_progress"), id: "msgbatch_1" },
            requestId: "req_a1",
          },
        },
        calls,
      ),
    );
    expect(
      (calls[0]?.body as { requests: unknown[] } | undefined)?.requests,
    ).toEqual([{ custom_id: "a", params: chatRequest("a").body }]);
  });

  it("passes the gateway's refusal on in the error contract, and records nothing", async () => {
    const key = await organization();
    const answer = await batches.createBatch(
      key,
      AUTH,
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a")],
      },
      scriptedGateway(
        {
          "POST /v1/batches": {
            status: 400,
            body: {
              is_bifrost_error: false,
              status_code: 400,
              error: {
                code: 400,
                message:
                  "This model has no batch price: batches of it are not available.",
                metadata: {
                  limit_source: "credits",
                  reason: "cost_cannot_be_bounded",
                  remedy_hint: "Remove the feature.",
                },
              },
            },
            requestId: "req_r1",
          },
        },
        [],
      ),
    );
    expect(answer).toEqual({
      ok: false,
      status: 400,
      message:
        "This model has no batch price: batches of it are not available.",
      metadata: {
        limit_source: "credits",
        reason: "cost_cannot_be_bounded",
        remedy_hint: "Remove the feature.",
      },
    });
    const [count] =
      await sql`select count(*)::int as n from batch where organization_id = ${key.organizationId}`;
    expect(count?.n).toBe(0);
  });

  it("refuses a batch when the organization's data policy requires zero retention", async () => {
    const key = await organization(true);
    const calls: Call[] = [];
    const answer = await batches.createBatch(
      key,
      AUTH,
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a")],
      },
      scriptedGateway({}, calls),
    );
    expect(answer).toMatchObject({
      ok: false,
      status: 403,
      metadata: { reason: "retention_not_allowed" },
    });
    expect(calls).toEqual([]);
  });

  it("reads, lists and pages results for the key that made the batch, with the ledger's cost in SAR", async () => {
    const key = await organization();
    const created = await batches.createBatch(
      key,
      AUTH,
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a"), chatRequest("b")],
      },
      scriptedGateway(
        {
          "POST /v1/batches": {
            status: 200,
            body: providerBatch("validating", "batch_up_2"),
            requestId: "req_r2",
          },
        },
        [],
      ),
    );
    const id = created.ok ? (created.body as { id: string }).id : "";
    // the gateway charged the batch: 0.004 SAR under the create's request id
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, reference, metadata,
        cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`le_${id}`}, ${key.organizationId}, -4000, 'usage', ${`batch:openai:batch_up_2:${id}`}, 'req_r2',
              ${sql.json({ request_type: "batch_create", total_tokens: 3000 })}, 1067, 3750000, 0, 3750000)`;
    const gateway = scriptedGateway(
      {
        "GET /v1/batches/batch_up_2": {
          status: 200,
          body: providerBatch("completed", "batch_up_2"),
          requestId: "x",
        },
        "GET /v1/batches/batch_up_2/results": {
          status: 200,
          body: {
            batch_id: "batch_up_1",
            results: [
              result("a"),
              result("b"),
              {
                custom_id: "c",
                error: { type: "server_error", message: "boom" },
              },
            ],
          },
          requestId: "x",
        },
      },
      [],
    );
    const read = await batches.getBatch(key, AUTH, id, gateway);
    expect(read).toMatchObject({
      ok: true,
      body: {
        id,
        status: "completed",
        finalized_at: 2,
        request_counts: { total: 2, completed: 2, failed: 0 },
        usage: { total_tokens: 3000, cost: 0.004, is_byok: false },
      },
    });
    const first = await batches.batchResults(
      key,
      AUTH,
      id,
      { limit: 2 },
      gateway,
    );
    expect(first).toMatchObject({
      ok: true,
      body: {
        object: "list",
        has_more: true,
        data: [
          {
            custom_id: "a",
            response: {
              status_code: 200,
              request_id: "gen-req_r2",
              body: { id: "gen-req_r2", model: "openai/gpt-4o-mini" },
            },
            error: null,
          },
          { custom_id: "b" },
        ],
      },
    });
    const cursor = first.ok
      ? (first.body as { next_cursor: string }).next_cursor
      : "";
    const second = await batches.batchResults(
      key,
      AUTH,
      id,
      { limit: 2, cursor },
      gateway,
    );
    expect(second).toMatchObject({
      ok: true,
      body: {
        has_more: false,
        next_cursor: null,
        data: [
          {
            custom_id: "c",
            response: null,
            error: { type: "server_error", message: "boom" },
          },
        ],
      },
    });
    const listed = await batches.listBatches(key, AUTH, {}, gateway);
    expect(listed).toMatchObject({
      ok: true,
      body: { object: "list", data: [{ id }], has_more: false },
    });

    // another key of the same organization does not see it, as the gateway binds a batch to its key
    const other = { ...key, id: "key_other", virtualKeyId: "vk_other" };
    expect(await batches.getBatch(other, AUTH, id, gateway)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await batches.listBatches(other, AUTH, {}, gateway)).toMatchObject({
      body: { data: [] },
    });
  });

  it("deletes a finished batch at the provider, 409 while it runs, and its results are gone after", async () => {
    const key = await organization();
    const created = await batches.createBatch(
      key,
      AUTH,
      {
        model: "openai/gpt-4o-mini",
        endpoint: "/v1/chat/completions",
        requests: [chatRequest("a")],
      },
      scriptedGateway(
        {
          "POST /v1/batches": {
            status: 200,
            body: providerBatch("validating", "batch_up_3"),
            requestId: "req_d1",
          },
        },
        [],
      ),
    );
    const id = created.ok ? (created.body as { id: string }).id : "";
    const deleted: string[] = [];
    const running = scriptedGateway(
      {
        "GET /v1/batches/batch_up_3": {
          status: 200,
          body: providerBatch("in_progress", "batch_up_3"),
          requestId: "x",
        },
      },
      [],
      deleted,
    );
    expect(await batches.deleteBatch(key, AUTH, id, running)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(deleted).toEqual([]);
    const finished = scriptedGateway(
      {
        "GET /v1/batches/batch_up_3": {
          status: 200,
          body: providerBatch("completed", "batch_up_3"),
          requestId: "x",
        },
        "GET /v1/batches/batch_up_3/results": {
          status: 200,
          body: { batch_id: "batch_up_3", results: [] },
          requestId: "x",
        },
      },
      [],
      deleted,
    );
    // finished but not charged yet: its results are what it is charged from, so they stay
    expect(await batches.deleteBatch(key, AUTH, id, finished)).toMatchObject({
      ok: false,
      status: 409,
      message: expect.stringContaining("being charged"),
    });
    expect(deleted).toEqual([]);
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, reference, metadata,
        cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`le_${id}`}, ${key.organizationId}, -900, 'usage', ${`batch:openai:batch_up_3`}, 'req_d1',
              ${sql.json({ request_type: "batch_create", total_tokens: 100 })}, 240, 3750000, 0, 3750000)`;
    expect(await batches.deleteBatch(key, AUTH, id, finished)).toEqual({
      ok: true,
      status: 200,
      body: { id, object: "batch", deleted: true },
    });
    expect(deleted).toEqual(["openai/batch_up_3"]);
    expect(
      await batches.batchResults(key, AUTH, id, {}, finished),
    ).toMatchObject({ ok: false, status: 410 });
    // the record and the charge stay, as OpenRouter keeps its billing records
    expect(await batches.getBatch(key, AUTH, id, finished)).toMatchObject({
      ok: true,
      body: { id, status: "completed" },
    });
  });

  it("deletes the prompts and results of batches past their keep period, never one still in its window", async () => {
    const key = await organization();
    const old = new Date("2026-10-01T00:00:00Z");
    for (const [suffix, createdAt, keepUntil] of [
      ["expired", old, new Date("2026-10-31T00:00:00Z")],
      ["kept", old, new Date("2027-01-01T00:00:00Z")],
      [
        "fresh",
        new Date("2026-12-01T09:00:00Z"),
        new Date("2026-12-01T09:30:00Z"),
      ],
    ] as const) {
      await sql`insert into batch (id, organization_id, api_key_id, virtual_key_id, provider, provider_batch_id, model, endpoint,
          request_count, request_id, status, keep_until, created_at)
        values (${`batch-${suffix}-${key.organizationId}`}, ${key.organizationId}, null, ${key.virtualKeyId}, 'openai',
                ${`up_${suffix}_${key.organizationId}`}, 'openai/gpt-4o-mini', '/v1/chat/completions', 1, ${`req_${suffix}`},
                'completed', ${keepUntil}, ${createdAt})`;
    }
    const deleted: string[] = [];
    const count = await batches.deleteExpiredBatches(
      new Date("2026-12-01T10:00:00Z"),
      scriptedGateway({}, [], deleted),
    );
    expect(count).toBeGreaterThanOrEqual(1);
    expect(deleted).toContain(`openai/up_expired_${key.organizationId}`);
    expect(deleted).not.toContain(`openai/up_kept_${key.organizationId}`);
    expect(deleted).not.toContain(`openai/up_fresh_${key.organizationId}`);
  });
});
