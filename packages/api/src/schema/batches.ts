import * as z from "zod";

/** The endpoints a batch runs, as OpenRouter names them (C8). */
export const BATCH_ENDPOINTS = [
  "/v1/chat/completions",
  "/v1/responses",
  "/v1/messages",
  "/v1/embeddings",
] as const;

/** A batch's create, OpenRouter's shape: its requests inline, one model and one endpoint. */
export const createBatchSchema = z.object({
  model: z.string().regex(/^[^/\s]+\/\S+$/, "Name the model as provider/model"),
  endpoint: z.enum(BATCH_ENDPOINTS),
  completion_window: z.literal("24h").optional(),
  requests: z
    .array(
      z.object({
        custom_id: z.string().min(1).max(64),
        body: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1),
  metadata: z.record(z.string(), z.string()).optional(),
});

export type CreateBatchInput = z.infer<typeof createBatchSchema>;

/** A page of a list or of results: OpenRouter's limit (1 to 1,000) and cursor. */
export const batchPageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  cursor: z.string().max(64).optional(),
});
