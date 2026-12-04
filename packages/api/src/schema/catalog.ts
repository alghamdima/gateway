import * as z from "zod";

import {
  CATALOG_APP_STATUSES,
  CATALOG_INPUT_MODALITIES,
  CATALOG_MODEL_STATUSES,
  CATALOG_OUTPUT_MODALITIES,
  CATALOG_PRICE_UNITS,
  MAX_CATALOG_APP_NAME_LENGTH,
  MAX_CATALOG_APP_ORIGIN_LENGTH,
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_ID_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
  MAX_CATALOG_PROVIDER_DESCRIPTION_LENGTH,
  MAX_CATALOG_PROVIDER_ID_LENGTH,
  MAX_CATALOG_PROVIDER_LOGO_BYTES,
  MAX_CATALOG_PROVIDER_NAME_LENGTH,
  MAX_CATALOG_PROVIDER_URL_LENGTH,
  MAX_FREE_BOUGHT_THRESHOLD_MICRO_SAR,
  MAX_FREE_DAILY_REQUESTS,
  MAX_FREE_REQUESTS_PER_MINUTE,
  MAX_FREE_OUTPUT_TOKENS,
  MAX_IMAGE_OUTPUT_TOKENS,
  MAX_SPEECH_SECONDS_PER_1K_CHARS,
  MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND,
  MAX_BATCH_HOLD_HOURS,
  MAX_BATCH_REQUESTS,
  MAX_BATCH_KEEP_DAYS,
  MAX_VIDEO_SECONDS,
  MAX_MIN_CALLS_FOR_STATS,
  PROVIDER_REGIONS,
} from "@workspace/db/schema";

export {
  CATALOG_INPUT_MODALITIES,
  CATALOG_MODEL_STATUSES,
  CATALOG_OUTPUT_MODALITIES,
  CATALOG_PRICE_UNITS,
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
  MAX_IMAGE_OUTPUT_TOKENS,
  MAX_MIN_CALLS_FOR_STATS,
  MAX_SPEECH_SECONDS_PER_1K_CHARS,
  MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND,
  MAX_BATCH_HOLD_HOURS,
  MAX_BATCH_REQUESTS,
  MAX_BATCH_KEEP_DAYS,
  MAX_VIDEO_SECONDS,
  PROVIDER_REGIONS,
};

/** What staff set about the catalog's figures (CAT-11). */
export const updateCatalogSettingsSchema = z
  .object({
    minCallsForStats: z.number().int().min(1).max(MAX_MIN_CALLS_FOR_STATS),
    isTrafficPublic: z.boolean(),
    /** Free models (SPEC C3, D8). */
    isFreeModelsEnabled: z.boolean(),
    freeDailyRequests: z.number().int().min(0).max(MAX_FREE_DAILY_REQUESTS),
    freeDailyRequestsBought: z
      .number()
      .int()
      .min(0)
      .max(MAX_FREE_DAILY_REQUESTS),
    /** The free requests any account may make a minute (as OpenRouter: 20). */
    freeRequestsPerMinute: z
      .number()
      .int()
      .min(1)
      .max(MAX_FREE_REQUESTS_PER_MINUTE),
    freeBoughtThresholdMicroSar: z
      .number()
      .int()
      .min(0)
      .max(MAX_FREE_BOUGHT_THRESHOLD_MICRO_SAR),
    freeMaxOutputTokens: z.number().int().min(1).max(MAX_FREE_OUTPUT_TOKENS),
    freeMaxInputTokens: z.number().int().min(1).max(MAX_FREE_OUTPUT_TOKENS),
    transcriptionMinBytesPerSecond: z
      .number()
      .int()
      .min(1)
      .max(MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND),
    /** Batches (C8): a hold outlives the provider's 24-hour window. */
    batchHoldHours: z.number().int().min(25).max(MAX_BATCH_HOLD_HOURS),
    batchMaxRequests: z.number().int().min(1).max(MAX_BATCH_REQUESTS),
    batchKeepDays: z.number().int().min(1).max(MAX_BATCH_KEEP_DAYS),
    /** Videos (C8): made in minutes; the hold waits for the provider to finish. */
    videoHoldHours: z.number().int().min(1).max(MAX_BATCH_HOLD_HOURS),
  })
  .refine((s) => s.freeDailyRequestsBought >= s.freeDailyRequests, {
    message: "The limit once credit is bought cannot be lower",
    path: ["freeDailyRequestsBought"],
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
  /** Offered free (SPEC C3): free only while its price is also 0. Left out: unchanged. */
  isFree: z.boolean().optional(),
  /** The day it is scheduled to be retired (CAT-15); null: none. Left out: unchanged. */
  retiresOn: z.iso.date().nullable().optional(),
  /** The published model to move to; only with a date. Left out: unchanged. */
  replacementModelId: catalogModelIdSchema.nullable().optional(),
  /** Let the modalities follow the providers again (the ones sent are then ignored). */
  modalitiesFromProvider: z.boolean().optional(),
  /** Let the name, or the description, follow the provider again (the one sent is then ignored). */
  nameFromProvider: z.boolean().optional(),
  descriptionFromProvider: z.boolean().optional(),
});

export type UpdateCatalogModelInput = z.infer<typeof updateCatalogModelSchema>;

/** Publishing, hiding, or putting a model back to draft. */
export const setCatalogModelStatusSchema = z.object({
  id: catalogModelIdSchema,
  status: z.enum(CATALOG_MODEL_STATUSES),
});

/**
 * Staff approve an app under a name, hide it or put it back to pending, or
 * rename it (stage 8). The app is its origin, as the gateway cuts it.
 */
export const changeCatalogAppSchema = z
  .object({
    origin: z
      .string()
      .max(MAX_CATALOG_APP_ORIGIN_LENGTH)
      .regex(/^https?:\/\/[^/\s@]+$/),
    status: z.enum(CATALOG_APP_STATUSES).optional(),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(MAX_CATALOG_APP_NAME_LENGTH)
      .optional(),
  })
  .refine((change) => change.status ?? change.displayName, {
    message: "Give a status, a name or both",
  });

export type ChangeCatalogAppInput = z.infer<typeof changeCatalogAppSchema>;

/** A provider as the gateway names it (`openai`). */
export const catalogProviderIdSchema = z
  .string()
  .min(1)
  .max(MAX_CATALOG_PROVIDER_ID_LENGTH)
  .regex(/^[^/\s]+$/);

const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(MAX_CATALOG_PROVIDER_URL_LENGTH)
  .nullable();

/** What staff say about a provider (SPEC C10). */
export const saveProviderProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(MAX_CATALOG_PROVIDER_NAME_LENGTH),
  description: z.string().trim().max(MAX_CATALOG_PROVIDER_DESCRIPTION_LENGTH),
  /** ISO 3166-1 alpha-2, as `SA` or `US`. */
  headquarters: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  termsUrl: httpsUrl,
  privacyUrl: httpsUrl,
  acceptsByok: z.boolean(),
});

/** A provider's logo, base64-encoded: PNG, WebP or SVG, its type read from the bytes. */
export const setProviderLogoSchema = z.object({
  data: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_CATALOG_PROVIDER_LOGO_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

/** Attaching another provider's model to a catalog model, or detaching it (SPEC C10). */
export const catalogEndpointSchema = z.object({
  provider: catalogProviderIdSchema,
  providerModel: z.string().min(1).max(MAX_CATALOG_MODEL_ID_LENGTH),
});
export const attachCatalogEndpointSchema = catalogEndpointSchema.extend({
  modelId: catalogModelIdSchema,
});

/**
 * The most output tokens one image an endpoint makes can be (C8): what the credits plugin holds for
 * an image model the provider prices by tokens. Null clears it, and the model's images are refused.
 */
const imageTokensSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_IMAGE_OUTPUT_TOKENS)
  .nullable();
export const setEndpointImageTokensSchema = catalogEndpointSchema.extend({
  /** Any quality: high, max, auto or none given; and what low and medium fall back to. */
  imageOutputTokensMax: imageTokensSchema,
  /** A request for low quality, at any size. */
  imageOutputTokensLow: imageTokensSchema.default(null),
  /** A request for medium quality, at any size. */
  imageOutputTokensMedium: imageTokensSchema.default(null),
  /** One reference image of an edit, for a model priced by input image tokens. */
  imageInputTokensMax: imageTokensSchema.default(null),
});

/**
 * For a speech model whose provider prices its output audio (C8): the most output audio tokens and
 * seconds 1,000 characters of input make. Null clears a figure; with none the row needs, the
 * model's speech is refused.
 */
export const setEndpointSpeechFiguresSchema = catalogEndpointSchema.extend({
  speechOutputTokensPer1kChars: z
    .number()
    .int()
    .min(1)
    .max(MAX_IMAGE_OUTPUT_TOKENS)
    .nullable(),
  speechSecondsPer1kChars: z
    .number()
    .int()
    .min(1)
    .max(MAX_SPEECH_SECONDS_PER_1K_CHARS)
    .nullable(),
});

/**
 * For a transcription model the provider prices by tokens (C8): the most audio input and text
 * output tokens a minute of audio makes. Null clears a figure; without both, the model is refused.
 */
export const setEndpointTranscriptionFiguresSchema =
  catalogEndpointSchema.extend({
    transcriptionAudioTokensPerMinute: z
      .number()
      .int()
      .min(1)
      .max(MAX_IMAGE_OUTPUT_TOKENS)
      .nullable(),
    transcriptionOutputTokensPerMinute: z
      .number()
      .int()
      .min(1)
      .max(MAX_IMAGE_OUTPUT_TOKENS)
      .nullable(),
  });

/**
 * For a video model (C8): the durations in seconds and the sizes (`WIDTHxHEIGHT`) its videos may be
 * made in, the first of each the default, each listed once. Null clears them; without both, the
 * model's videos are refused.
 */
export const setEndpointVideoOptionsSchema = catalogEndpointSchema.extend({
  videoDurations: z
    .array(z.number().int().min(1).max(MAX_VIDEO_SECONDS))
    .min(1)
    .max(20)
    .refine(
      (values) => new Set(values).size === values.length,
      "List each duration once",
    )
    .nullable(),
  videoSizes: z
    .array(
      z
        .string()
        .regex(/^[1-9]\d{1,4}x[1-9]\d{1,4}$/, "Write a size as WIDTHxHEIGHT"),
    )
    .min(1)
    .max(20)
    .refine(
      (values) => new Set(values).size === values.length,
      "List each size once",
    )
    .nullable(),
});

/** Several models' status at once (from the admin's list). */
export const setCatalogModelsStatusSchema = z.object({
  ids: z.array(catalogModelIdSchema).min(1).max(500),
  status: z.enum(CATALOG_MODEL_STATUSES),
});

export const listCatalogModelsQuerySchema = z.object({
  status: z.enum(CATALOG_MODEL_STATUSES).optional(),
});

export const getCatalogModelQuerySchema = z.object({
  id: catalogModelIdSchema,
});

/** The catalog list's query (SPEC CAT-01 to CAT-06; modules/catalog/query.ts). */
export const CATALOG_SORTS = [
  "newest",
  "price-asc",
  "price-desc",
  "context-asc",
  "context-desc",
  "latency",
  "throughput",
] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

const flag = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

/**
 * The tabs of the catalog list, in OpenRouter's order and under its names (its models page,
 * `docs/platform/research/openrouter/01-models.png` and `01d-...`): the first ones show beside
 * "All", the rest under "More". A tab with no model yet still shows, with a count of 0.
 */
export const CATALOG_LIST_TABS = [
  "text",
  "image",
  "video",
  "speech",
  "decisions",
  "embeddings",
  "rerank",
  "transcription",
  "audio",
] as const;
export type CatalogListTab = (typeof CATALOG_LIST_TABS)[number];

export const catalogQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  /** The tab: one of the list's kinds of model. */
  output: z.enum(CATALOG_LIST_TABS).optional(),
  sort: z.enum(CATALOG_SORTS).optional(),
  input: z.enum(CATALOG_INPUT_MODALITIES).optional(),
  provider: z.string().max(64).optional(),
  author: z.string().max(64).optional(),
  /** Tokens. */
  minContext: z.coerce.number().int().min(0).max(100_000_000).optional(),
  /** SAR per 1M input tokens. */
  maxPrice: z.coerce.number().min(0).max(1_000_000).optional(),
  /** SAR per 1M output tokens. */
  maxOutputPrice: z.coerce.number().min(0).max(1_000_000).optional(),
  /** At least one endpoint in this region. */
  region: z.enum(PROVIDER_REGIONS).optional(),
  /** At least one endpoint that keeps no prompts or completions. */
  zeroRetention: flag,
  /** At least one endpoint that never trains on what it is sent. */
  noTraining: flag,
  /** Offered free (SPEC C3, CAT-14). */
  free: flag,
  pinned: flag,
});
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;
