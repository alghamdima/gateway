import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * The product's error contract on /api/v1, OpenRouter's shape (SPEC API-08,
 * docs/platform/api-errors.md): { error: { code, message, metadata? } }, with
 * metadata on refusals the caller can act on.
 */

export interface RefusalMetadata {
  limit_source: string;
  reason: string;
  remedy_hint: string;
}

export const apiError = (
  status: ContentfulStatusCode,
  message: string,
  metadata?: RefusalMetadata,
  retryAfterSeconds?: number,
) =>
  Response.json(
    {
      error: metadata
        ? {
            code: status,
            message,
            metadata: retryAfterSeconds
              ? { ...metadata, retry_after_seconds: retryAfterSeconds }
              : metadata,
          }
        : { code: status, message },
    },
    {
      status,
      headers: retryAfterSeconds
        ? { "Retry-After": String(retryAfterSeconds) }
        : undefined,
    },
  );
