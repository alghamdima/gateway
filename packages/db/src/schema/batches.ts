import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organization } from "./auth";
import { apiKey } from "./keys";

const at = () => timestamp({ withTimezone: true, mode: "date" });

/**
 * A batch a customer created on `/api/v1/batches` (C8, docs/platform/plans/batches.md): the
 * platform's record of it, beside the gateway's (`batch_jobs`, which polls and prices it). Its
 * prompts and results stay at the provider, never here, until the customer deletes the batch or
 * `keep_until` passes; the record and the ledger's charge stay after that, as OpenRouter keeps its
 * billing records.
 */
export const batch = pgTable(
  "batch",
  {
    /** The public id, `batch-` and a random part, as OpenRouter's. */
    id: text().primaryKey(),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** The key that created it: only that key reads, lists and deletes it (the gateway binds it so). */
    apiKeyId: text().references(() => apiKey.id, { onDelete: "set null" }),
    virtualKeyId: text().notNull(),
    provider: text().notNull(),
    /** The provider's id of the batch, which the gateway knows it by. */
    providerBatchId: text().notNull(),
    /** The model as the caller named it. */
    model: text().notNull(),
    endpoint: text().notNull(),
    requestCount: integer().notNull(),
    /** The gateway's id of the create request: the ledger's reference for the batch's charge. */
    requestId: text().notNull(),
    /** The status last read from the provider. */
    status: text().notNull(),
    /** When its prompts and results are deleted at the provider (catalog_settings.batch_keep_days). */
    keepUntil: at().notNull(),
    /** When they were deleted, by the customer or because keep_until passed. */
    deletedAt: at(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("batch_provider_batch_idx").on(t.provider, t.providerBatchId),
    index("batch_virtualKey_created_idx").on(t.virtualKeyId, t.createdAt),
    index("batch_keep_idx")
      .on(t.keepUntil)
      .where(sql`${t.deletedAt} is null`),
    check("batch_request_count_positive", sql`${t.requestCount} > 0`),
  ],
);

/**
 * A video a customer asked for on `/api/v1/videos` (C8, docs/platform/plans/videos.md): the
 * platform's record of it, beside the gateway's (`batch_jobs` kind video, which polls and prices
 * it). The video itself stays at the provider, never here, for as long as the provider keeps it.
 */
export const video = pgTable(
  "video",
  {
    /** The public id, `video-` and a random part. */
    id: text().primaryKey(),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** The key that asked for it: only that key reads it (the gateway binds it so). */
    apiKeyId: text().references(() => apiKey.id, { onDelete: "set null" }),
    virtualKeyId: text().notNull(),
    provider: text().notNull(),
    /** The gateway's id of the video (`<provider's id>:<provider>`). */
    providerVideoId: text().notNull(),
    /** The model as the caller named it. */
    model: text().notNull(),
    /** The gateway's id of the create request: the ledger's reference for the video's charge. */
    requestId: text().notNull(),
    /** The status last read from the provider, in OpenRouter's words. */
    status: text().notNull(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("video_provider_video_idx").on(t.providerVideoId),
    index("video_virtualKey_created_idx").on(t.virtualKeyId, t.createdAt),
  ],
);
