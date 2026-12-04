import * as z from "zod";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/server";

const pricingSchema = z.object({
  prompt: z.string(),
  completion: z.string(),
  input_cache_read: z.string().optional(),
  input_cache_write: z.string().optional(),
});

/** What GET /api/v1/models returns, as far as these pages read it. */
const catalogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      context_length: z.number().nullable(),
      architecture: z.object({
        input_modalities: z.array(z.string()),
        output_modalities: z.array(z.string()),
      }),
      pricing: pricingSchema,
      // the same prices in SAR at the current effective USD to SAR rate (ADR 0017)
      pricing_sar: pricingSchema,
      top_provider: z.object({
        max_completion_tokens: z.number().nullable(),
      }),
    }),
  ),
});

/**
 * The public model catalog (step 8.3), read from GET /api/v1/models: the
 * same list and the same prices an API client gets. Null when the catalog
 * cannot be read, so a page can say so instead of failing.
 */
export const getCatalog = async () => {
  try {
    const { data } = await handle(api.v1.models.$get, {
      schema: catalogSchema,
    })();
    return data;
  } catch {
    return null;
  }
};
