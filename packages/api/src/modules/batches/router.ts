import { Hono } from "hono";

import { logger } from "@workspace/shared/logger";

import { batchPageSchema, createBatchSchema } from "../../schema/batches";
import { apiError } from "../v1/errors";
import {
  batchResults,
  createBatch,
  deleteBatch,
  getBatch,
  listBatches,
} from "./batches";

import type { CallingKey } from "../v1/auth";
import type { BatchAnswer } from "./batches";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * `/api/v1/batches` (C8), OpenRouter's Batch API: create, list, read, results, delete. Every route
 * takes the caller's key (the v1 router checks it); the gateway is called with that same key.
 */

const answer = (result: BatchAnswer) =>
  result.ok
    ? Response.json(result.body, { status: result.status })
    : apiError(
        result.status as ContentfulStatusCode,
        result.message,
        result.metadata,
      );

const invalid = (message: string) => apiError(400, message);

export const batchesRouter = new Hono<{ Variables: { key: CallingKey } }>()
  // the gateway out of reach: the error contract, not an error page
  .onError((error) => {
    logger.error("batches: the gateway could not be reached", {
      error: error instanceof Error ? error.message : String(error),
    });
    return apiError(502, "Batches could not be reached. Try again shortly.");
  })
  .post("/", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const parsed = createBatchSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return invalid(
        issue
          ? `${issue.path.join(".") || "body"}: ${issue.message}`
          : "Invalid batch",
      );
    }
    return answer(
      await createBatch(
        c.var.key,
        c.req.header("Authorization") ?? "",
        parsed.data,
      ),
    );
  })
  .get("/", async (c) => {
    const page = batchPageSchema.safeParse(c.req.query());
    if (!page.success) {
      return invalid("limit must be 1 to 1000");
    }
    return answer(
      await listBatches(
        c.var.key,
        c.req.header("Authorization") ?? "",
        page.data,
      ),
    );
  })
  .get("/:id", async (c) =>
    answer(
      await getBatch(
        c.var.key,
        c.req.header("Authorization") ?? "",
        c.req.param("id"),
      ),
    ),
  )
  .get("/:id/results", async (c) => {
    const page = batchPageSchema.safeParse(c.req.query());
    if (!page.success) {
      return invalid("limit must be 1 to 1000");
    }
    return answer(
      await batchResults(
        c.var.key,
        c.req.header("Authorization") ?? "",
        c.req.param("id"),
        page.data,
      ),
    );
  })
  .delete("/:id", async (c) =>
    answer(
      await deleteBatch(
        c.var.key,
        c.req.header("Authorization") ?? "",
        c.req.param("id"),
      ),
    ),
  );
