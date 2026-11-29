import * as z from "zod";

import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_MODEL_STATUSES,
  CATALOG_OUTPUT_MODALITIES,
  CATALOG_PRICE_UNITS,
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_ID_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
  MAX_MIN_CALLS_FOR_STATS,
} from "@workspace/db/schema";

export {
  CATALOG_INPUT_MODALITIES,
  CATALOG_MODEL_STATUSES,
  CATALOG_OUTPUT_MODALITIES,
  CATALOG_PRICE_UNITS,
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
  MAX_MIN_CALLS_FOR_STATS,
};

/** What staff set about the catalog's figures (CAT-11). */
export const updateCatalogSettingsSchema = z.object({
  minCallsForStats: z.number().int().min(1).max(MAX_MIN_CALLS_FOR_STATS),
  isTrafficPublic: z.boolean(),
});

export type UpdateCatalogSettingsInput = z.infer<
  typeof updateCatalogSettingsSchema
>;

/** A catalog model's id, as customers send it (`openai/gpt-4o`). */
export const catalogModelIdSchema = z
  .string()
  .min(3)
  .max(MAX_CATALOG_MODEL_ID_LENGTH)
  .regex(/^[^/\s]+\/\S+$/);

const modalities = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .array(z.enum(values))
    .min(1)
    .max(values.length)
    .refine((list) => new Set(list).size === list.length, {
      message: "Each modality once",
    });

/** What staff edit on a model (SPEC B1). */
export const updateCatalogModelSchema = z.object({
  id: catalogModelIdSchema,
  name: z.string().trim().min(1).max(MAX_CATALOG_MODEL_NAME_LENGTH),
  description: z.string().trim().max(MAX_CATALOG_MODEL_DESCRIPTION_LENGTH),
  inputModalities: modalities(CATALOG_INPUT_MODALITIES),
  outputModalities: modalities(CATALOG_OUTPUT_MODALITIES),
  releasedOn: z.iso.date().nullable(),
  priceUnit: z.enum(CATALOG_PRICE_UNITS),
});

export type UpdateCatalogModelInput = z.infer<typeof updateCatalogModelSchema>;

/** Publishing, hiding, or putting a model back to draft. */
export const setCatalogModelStatusSchema = z.object({
  id: catalogModelIdSchema,
  status: z.enum(CATALOG_MODEL_STATUSES),
});

export const listCatalogModelsQuerySchema = z.object({
  status: z.enum(CATALOG_MODEL_STATUSES).optional(),
});

export const getCatalogModelQuerySchema = z.object({
  id: catalogModelIdSchema,
});
