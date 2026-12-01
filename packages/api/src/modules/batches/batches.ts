import { and, desc, eq, isNull, lt, sql } from "@workspace/db";
import { batch, creditLedgerEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { getCatalogSettings } from "../catalog/settings";
import { getDataPolicy } from "../data-policy/policy";

import type { CreateBatchInput } from "../../schema/batches";
import type {
  GatewayClient,
  GatewayKeyAnswer,
} from "@workspace/gateway-client/server";

/**
 * Batches (C8, docs/platform/plans/batches.md), OpenRouter's API on /api/v1/batches: the requests
 * go inline, run at the provider's batch rate within 24 hours, and come back as pages of results.
 * The gateway does the work with the customer's own key (it holds the batch's cost, binds the batch
 * to the key, polls the provider and charges what the batch cost); this module keeps the
 * platform's record of each batch, answers in OpenRouter's shape (our ids, the model as named,
 * `usage.cost` in SAR from the ledger) and deletes the batch's prompts and results at the provider
 * when the customer deletes it or the period staff keep them for ends.
 */

/** Statuses after which a batch changes no more. */
const TERMINAL = new Set(["completed", "failed", "expired", "cancelled"]);

/** A batch runs within 24 hours; its files are deleted only after it can no longer be running. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** The longest a provider may take past its window to finish and the gateway to read it. */
const SETTLE_MARGIN_MS = WINDOW_MS;

/** The results a page carries when the caller names no limit (OpenRouter's default). */
const DEFAULT_RESULTS_PAGE = 500;
/** The batches a page of the list carries when the caller names no limit. */
const DEFAULT_LIST_PAGE = 20;
const MAX_LIST_PAGE = 100;

export type BatchRow = typeof batch.$inferSelect;

/** An answer the caller gets: a body and its status, or the error contract's. */
export type BatchAnswer =
  | { ok: true; status: 200 | 202; body: unknown }
  | {
      ok: false;
      status: number;
      message: string;
      metadata?: { limit_source: string; reason: string; remedy_hint: string };
    };

const generationId = (requestId: string) => `gen-${requestId}`;

/** The provider a model belongs to: the part of its name before the slash. */
const providerOf = (model: string) => model.slice(0, model.indexOf("/"));

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A gateway refusal or failure as the error contract (docs/platform/api-errors.md). */
const refusalOf = (answer: GatewayKeyAnswer): BatchAnswer => {
  const error = asRecord(asRecord(answer.body).error);
  const metadata = asRecord(error.metadata);
  const message =
    typeof error.message === "string" && error.message
      ? error.message
      : "The batch could not be reached at its provider. Try again shortly.";
  return {
    ok: false,
    status: answer.status >= 400 ? answer.status : 502,
    message,
    ...(typeof metadata.reason === "string"
      ? {
          metadata: {
            limit_source:
              typeof metadata.limit_source === "string"
                ? metadata.limit_source
                : "",
            reason: metadata.reason,
            remedy_hint:
              typeof metadata.remedy_hint === "string"
                ? metadata.remedy_hint
                : "",
          },
        }
      : {}),
  };
};

const notFound = (): BatchAnswer => ({
  ok: false,
  status: 404,
  message: "Batch not found",
});

/** The status in OpenRouter's words: Anthropic's "ended" is a completed batch. */
const statusOf = (status: unknown, fallback: string) => {
  if (status === "ended") {
    return "completed";
  }
  return typeof status === "string" && status ? status : fallback;
};

/** What the ledger charged a batch, in micro-SAR, and its tokens; null until it is charged. */
const chargeOf = async (row: BatchRow) => {
  const [charged] = await db
    .select({
      amount: sql<string | null>`-sum(${creditLedgerEntry.amount})`,
      tokens: sql<
        string | null
      >`sum((${creditLedgerEntry.metadata}->>'total_tokens')::bigint)`,
      entries: sql<number>`count(*)::int`,
    })
    .from(creditLedgerEntry)
    .where(
      and(
        eq(creditLedgerEntry.organizationId, row.organizationId),
        eq(creditLedgerEntry.kind, "usage"),
        eq(creditLedgerEntry.reference, row.requestId),
      ),
    );
  if (!charged || charged.entries === 0) {
    return null;
  }
  return {
    microSar: Number(charged.amount ?? 0),
    tokens: charged.tokens === null ? null : Number(charged.tokens),
  };
};

/** The batch object, OpenRouter's shape, from our record and the provider's latest word on it. */
export const batchObject = async (
  row: BatchRow,
  provider: Record<string, unknown> | null,
) => {
  const status = statusOf(provider?.status, row.status);
  const counts = asRecord(provider?.request_counts);
  const createdAt = Math.floor(row.createdAt.getTime() / 1000);
  const finalizedAt = [
    "completed_at",
    "failed_at",
    "expired_at",
    "cancelled_at",
  ].map((field) => provider?.[field]);
  const charged = await chargeOf(row);
  const errors = asRecord(provider?.errors).data;
  const firstError = Array.isArray(errors) ? asRecord(errors[0]) : {};
  return {
    id: row.id,
    object: "batch",
    endpoint: row.endpoint,
    model: row.model,
    completion_window: "24h",
    status,
    created_at: createdAt,
    finalized_at:
      finalizedAt.find((value): value is number => typeof value === "number") ??
      null,
    provider: row.provider,
    expires_at:
      typeof provider?.expires_at === "number"
        ? provider.expires_at
        : createdAt + WINDOW_MS / 1000,
    request_counts: {
      // a provider counts nothing while it validates (OpenAI): the requests sent are the total
      total:
        typeof counts.total === "number" && counts.total > 0
          ? counts.total
          : row.requestCount,
      completed:
        typeof counts.completed === "number"
          ? counts.completed
          : Number(counts.succeeded ?? 0),
      failed: typeof counts.failed === "number" ? counts.failed : 0,
    },
    // what the ledger charged, in SAR: the batch's cost once the provider has finished it
    usage: charged
      ? {
          prompt_tokens: null,
          completion_tokens: null,
          total_tokens: charged.tokens,
          cost: charged.microSar / 1_000_000,
          is_byok: false,
        }
      : null,
    results: null,
    error:
      status === "failed"
        ? {
            message:
              typeof firstError.message === "string"
                ? firstError.message
                : "The batch failed at its provider.",
          }
        : null,
    deleted_at: row.deletedAt
      ? Math.floor(row.deletedAt.getTime() / 1000)
      : null,
  };
};

/** The request the gateway is sent: each request in the body its provider runs a batch of. */
const engineBatch = (input: CreateBatchInput) => {
  const isAnthropic = providerOf(input.model) === "anthropic";
  return {
    model: input.model,
    endpoint: input.endpoint,
    completion_window: "24h",
    ...(input.metadata ? { metadata: input.metadata } : {}),
    requests: input.requests.map(({ custom_id, body }) =>
      isAnthropic
        ? { custom_id, params: body }
        : { custom_id, method: "POST", url: input.endpoint, body },
    ),
  };
};

export interface CallingBatchKey {
  id: string;
  organizationId: string;
  virtualKeyId: string;
}

/** Creates a batch with the caller's key: 202 and the batch object, or the refusal. */
export const createBatch = async (
  key: CallingBatchKey,
  authorization: string,
  input: CreateBatchInput,
  gateway: GatewayClient = getGateway(),
  now = new Date(),
): Promise<BatchAnswer> => {
  // a batch's prompts and results wait at the provider until it is read and deleted
  const policy = await getDataPolicy(key.organizationId, gateway);
  if (policy.requireZeroRetention) {
    return {
      ok: false,
      status: 403,
      message:
        "Your data policy requires zero retention, and a batch keeps its prompts and results at the provider until it is deleted.",
      metadata: {
        limit_source: "data_policy",
        reason: "retention_not_allowed",
        remedy_hint:
          "Send the requests one by one, or allow retention in the organization's data policy.",
      },
    };
  }
  const answer = await gateway.asKey(
    authorization,
    "POST",
    "/v1/batches",
    engineBatch(input),
  );
  const created = asRecord(answer.body);
  if (answer.status !== 200 || typeof created.id !== "string") {
    return refusalOf(answer);
  }
  const { batchKeepDays } = await getCatalogSettings();
  const [row] = await db
    .insert(batch)
    .values({
      id: `batch-${generateId()}`,
      organizationId: key.organizationId,
      apiKeyId: key.id,
      virtualKeyId: key.virtualKeyId,
      provider: providerOf(input.model),
      providerBatchId: created.id,
      model: input.model,
      endpoint: input.endpoint,
      requestCount: input.requests.length,
      requestId: answer.requestId,
      status: statusOf(created.status, "validating"),
      keepUntil: new Date(now.getTime() + batchKeepDays * 86_400_000),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) {
    throw new Error("the batch record was not written");
  }
  return { ok: true, status: 202, body: await batchObject(row, created) };
};

/** The caller's key's batch: only the key that made a batch reads it, as the gateway binds it. */
const ownBatch = async (key: CallingBatchKey, id: string) => {
  const [row] = await db
    .select()
    .from(batch)
    .where(
      and(
        eq(batch.id, id),
        eq(batch.organizationId, key.organizationId),
        eq(batch.virtualKeyId, key.virtualKeyId),
      ),
    );
  return row;
};

/** The provider's latest word on a batch, recorded; null when it is deleted or unreachable. */
const refresh = async (
  row: BatchRow,
  authorization: string,
  gateway: GatewayClient,
): Promise<Record<string, unknown> | null> => {
  if (row.deletedAt) {
    return null;
  }
  const answer = await gateway.asKey(
    authorization,
    "GET",
    `/v1/batches/${encodeURIComponent(row.providerBatchId)}?provider=${encodeURIComponent(row.provider)}`,
  );
  const provider = asRecord(answer.body);
  if (answer.status !== 200 || typeof provider.id !== "string") {
    return null;
  }
  const status = statusOf(provider.status, row.status);
  if (status !== row.status) {
    await db
      .update(batch)
      .set({ status, updatedAt: new Date() })
      .where(eq(batch.id, row.id));
    row.status = status;
  }
  return provider;
};

export const getBatch = async (
  key: CallingBatchKey,
  authorization: string,
  id: string,
  gateway: GatewayClient = getGateway(),
): Promise<BatchAnswer> => {
  const row = await ownBatch(key, id);
  if (!row) {
    return notFound();
  }
  const provider = await refresh(row, authorization, gateway);
  return { ok: true, status: 200, body: await batchObject(row, provider) };
};

/** An opaque cursor: where the next page starts. */
const cursorOf = (offset: number) =>
  Buffer.from(String(offset)).toString("base64url");
const offsetOf = (cursor: string | undefined) => {
  if (!cursor) {
    return 0;
  }
  const offset = Number(Buffer.from(cursor, "base64url").toString());
  return Number.isInteger(offset) && offset >= 0 ? offset : 0;
};

/** The caller's key's batches, newest first; the unfinished ones on the page read again. */
export const listBatches = async (
  key: CallingBatchKey,
  authorization: string,
  { limit, cursor }: { limit?: number; cursor?: string },
  gateway: GatewayClient = getGateway(),
): Promise<BatchAnswer> => {
  const size = Math.min(limit ?? DEFAULT_LIST_PAGE, MAX_LIST_PAGE);
  const offset = offsetOf(cursor);
  const rows = await db
    .select()
    .from(batch)
    .where(
      and(
        eq(batch.organizationId, key.organizationId),
        eq(batch.virtualKeyId, key.virtualKeyId),
      ),
    )
    .orderBy(desc(batch.createdAt), desc(batch.id))
    .limit(size + 1)
    .offset(offset);
  const page = rows.slice(0, size);
  const data = await Promise.all(
    page.map(async (row) =>
      batchObject(
        row,
        TERMINAL.has(row.status)
          ? null
          : await refresh(row, authorization, gateway),
      ),
    ),
  );
  const hasMore = rows.length > size;
  return {
    ok: true,
    status: 200,
    body: {
      object: "list",
      data,
      has_more: hasMore,
      next_cursor: hasMore ? cursorOf(offset + size) : null,
    },
  };
};

/** One result's answer body as the platform's: its generation id and the model as named. */
const publicBody = (body: unknown, row: BatchRow) => {
  const record = asRecord(body);
  if (Object.keys(record).length === 0) {
    return body ?? null;
  }
  return {
    ...record,
    ...(typeof record.id === "string"
      ? { id: generationId(row.requestId) }
      : {}),
    ...(typeof record.model === "string" ? { model: row.model } : {}),
  };
};

/** A page of a batch's results, OpenRouter's shape. */
export const batchResults = async (
  key: CallingBatchKey,
  authorization: string,
  id: string,
  { limit, cursor }: { limit?: number; cursor?: string },
  gateway: GatewayClient = getGateway(),
): Promise<BatchAnswer> => {
  const row = await ownBatch(key, id);
  if (!row) {
    return notFound();
  }
  if (row.deletedAt) {
    return {
      ok: false,
      status: 410,
      message:
        "This batch's results were deleted: on request, or when the time they are kept for ended.",
    };
  }
  const answer = await gateway.asKey(
    authorization,
    "GET",
    `/v1/batches/${encodeURIComponent(row.providerBatchId)}/results?provider=${encodeURIComponent(row.provider)}`,
  );
  if (answer.status !== 200) {
    return refusalOf(answer);
  }
  const results = asRecord(answer.body).results;
  const all = Array.isArray(results) ? results : [];
  const size = limit ?? DEFAULT_RESULTS_PAGE;
  const offset = offsetOf(cursor);
  const page = all.slice(offset, offset + size);
  const data = page.map((raw, index) => {
    const item = asRecord(raw);
    const response = asRecord(item.response);
    const result = asRecord(item.result);
    const succeeded =
      Object.keys(response).length > 0
        ? {
            status_code:
              typeof response.status_code === "number"
                ? response.status_code
                : 200,
            request_id: generationId(row.requestId),
            body: publicBody(response.body, row),
          }
        : result.type === "succeeded"
          ? {
              status_code: 200,
              request_id: generationId(row.requestId),
              body: publicBody(result.message, row),
            }
          : null;
    const error = asRecord(item.error);
    return {
      id: `${row.id}-${offset + index}`,
      custom_id: typeof item.custom_id === "string" ? item.custom_id : null,
      response: succeeded,
      error: succeeded
        ? null
        : {
            type:
              typeof error.type === "string" ? error.type : "request_failed",
            message:
              typeof error.message === "string"
                ? error.message
                : typeof result.type === "string"
                  ? `The request ${result.type}.`
                  : "The request failed.",
          },
    };
  });
  const hasMore = offset + size < all.length;
  return {
    ok: true,
    status: 200,
    body: {
      object: "list",
      data,
      has_more: hasMore,
      next_cursor: hasMore ? cursorOf(offset + size) : null,
    },
  };
};

/** Deletes a batch's prompts and results at the provider, and records it. */
const deleteAtProvider = async (row: BatchRow, gateway: GatewayClient) => {
  // false: the gateway has no record of it, so nothing of it is kept there to delete
  await gateway.deleteBatchJob(row.provider, row.providerBatchId);
  await db
    .update(batch)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(batch.id, row.id), isNull(batch.deletedAt)));
};

/** Deletes a finished batch's prompts and results; one still running is 409, as OpenRouter's. */
export const deleteBatch = async (
  key: CallingBatchKey,
  authorization: string,
  id: string,
  gateway: GatewayClient = getGateway(),
): Promise<BatchAnswer> => {
  const row = await ownBatch(key, id);
  if (!row) {
    return notFound();
  }
  if (!row.deletedAt) {
    await refresh(row, authorization, gateway);
    if (!TERMINAL.has(row.status)) {
      return {
        ok: false,
        status: 409,
        message:
          "The batch is still running: delete it once it has completed, failed, expired or been cancelled.",
      };
    }
    // its results are what it is charged from: not deleted before the charge is in the ledger.
    // Reading them has the gateway charge it at once (the engine's accounting settles on a read)
    if (row.status !== "failed" && !(await chargeOf(row))) {
      await gateway.asKey(
        authorization,
        "GET",
        `/v1/batches/${encodeURIComponent(row.providerBatchId)}/results?provider=${encodeURIComponent(row.provider)}`,
      );
      if (!(await chargeOf(row))) {
        return {
          ok: false,
          status: 409,
          message: "The batch is being charged: delete it again in a minute.",
        };
      }
    }
    await deleteAtProvider(row, gateway);
  }
  return {
    ok: true,
    status: 200,
    body: { id: row.id, object: "batch", deleted: true },
  };
};

/**
 * Deletes at the provider the prompts and results of every batch past the period staff keep them
 * for (the internal job). A batch is touched only once it can no longer be running: its window and
 * the time to settle it have passed. Returns how many were deleted.
 */
export const deleteExpiredBatches = async (
  now = new Date(),
  gateway: GatewayClient = getGateway(),
) => {
  const rows = await db
    .select()
    .from(batch)
    .where(
      and(
        isNull(batch.deletedAt),
        lt(batch.keepUntil, now),
        lt(
          batch.createdAt,
          new Date(now.getTime() - WINDOW_MS - SETTLE_MARGIN_MS),
        ),
      ),
    )
    .limit(200);
  let deleted = 0;
  for (const row of rows) {
    // one batch the provider will not delete does not stop the others; it is tried next hour
    try {
      await deleteAtProvider(row, gateway);
      deleted += 1;
    } catch (error) {
      logger.error("batch retention: could not delete batch", {
        batch: row.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return deleted;
};
