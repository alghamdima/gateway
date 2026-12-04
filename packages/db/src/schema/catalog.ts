import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { user } from "./auth";

/**
 * The model catalog's own data (docs/platform/plans/model-page.md, SPEC CAT-11
 * and CAT-12): what each endpoint did, hour by hour, and what staff set about
 * showing it.
 *
 * An endpoint is one way a model is served: the provider, the model as that
 * provider names it, the provider key that carried the call (its region and
 * data terms are in `provider_endpoint`, its price in `model_price`) and the
 * service tier the provider served it at. It is not a table of its own: it is
 * that tuple, and a model has as many endpoints as tuples that serve it.
 */

/** How many buckets each timing histogram has; the gateway's EndpointStatsBuckets. */
export const ENDPOINT_STAT_BUCKETS = 64;

const at = () => timestamp({ withTimezone: true, mode: "date" });
const count = () => bigint({ mode: "number" }).notNull().default(0);
const usd = () =>
  numeric({ precision: 24, scale: 12, mode: "number" }).notNull().default(0);
const histogram = () => bigint({ mode: "number" }).array().notNull();

/**
 * One endpoint's attempts in one UTC hour, as the gateway counted them from
 * its log (`GET /api/logs/endpoints/hourly`). Filled by the statistics job
 * (`modules/catalog/stats-job.ts`), which rewrites whole hours, so a row is
 * always the gateway's answer for that hour and running the job again changes
 * nothing. The gateway's log is kept for a limited time; these rows are kept,
 * so a chart reaches further back than the log.
 *
 * The three timings are histograms, not percentiles: the counts of two hours
 * or two endpoints add up, percentiles do not. Their bucket bounds are in
 * `endpoint_stat_state`.
 */
export const modelEndpointStatHourly = pgTable(
  "model_endpoint_stat_hourly",
  {
    /** The start of the hour, UTC. */
    hour: at().notNull(),
    /** The gateway's provider name. */
    provider: text().notNull(),
    /** The model as the gateway's catalog names it. */
    model: text().notNull(),
    /** The gateway's key_id of the provider key; '' for a keyless provider. */
    providerKeyId: text().notNull().default(""),
    /** As the provider reported it; '' when it reported none. */
    serviceTier: text().notNull().default(""),
    /** Calls that reached the provider and ended. */
    attempts: count(),
    /** Of which answered. */
    succeeded: count(),
    /** Of the answered, how many were streams. */
    streamed: count(),
    promptTokens: count(),
    completionTokens: count(),
    /** Part of the completion tokens. */
    reasoningTokens: count(),
    /** Part of the prompt tokens. */
    cachedReadTokens: count(),
    /**
     * Of the answered calls (stage 8): those that made a tool call and how
     * many of those calls were malformed, and those that asked for JSON and
     * how many replies did not parse. Hours before the gateway counted them
     * have 0 checked, which shows as no data, never as 0%.
     */
    toolCallsChecked: count(),
    toolCallsInvalid: count(),
    structuredChecked: count(),
    structuredInvalid: count(),
    /** What the answered calls cost at the provider, USD, split as the catalog priced them. */
    inputCostUsd: usd(),
    outputCostUsd: usd(),
    costUsd: usd(),
    /** Request received to response finished, answered calls. */
    latencyMs: histogram(),
    /** Streams only. */
    timeToFirstTokenMs: histogram(),
    /** Completion tokens per second of the provider's own time. */
    throughput: histogram(),
  },
  (t) => [
    primaryKey({
      columns: [t.hour, t.provider, t.model, t.providerKeyId, t.serviceTier],
    }),
    // a model's page reads its endpoints over a window
    index("model_endpoint_stat_hourly_model_hour_idx").on(
      t.provider,
      t.model,
      t.hour,
    ),
    check(
      "model_endpoint_stat_hourly_on_the_hour",
      sql`date_trunc('hour', ${t.hour}) = ${t.hour}`,
    ),
    check(
      "model_endpoint_stat_hourly_counts",
      sql`${t.attempts} >= 0 and ${t.succeeded} between 0 and ${t.attempts} and ${t.streamed} between 0 and ${t.succeeded}
        and ${t.promptTokens} >= 0 and ${t.completionTokens} >= 0 and ${t.reasoningTokens} >= 0 and ${t.cachedReadTokens} >= 0
        and ${t.inputCostUsd} >= 0 and ${t.outputCostUsd} >= 0 and ${t.costUsd} >= 0`,
    ),
    check(
      "model_endpoint_stat_hourly_histograms",
      sql`cardinality(${t.latencyMs}) = ${sql.raw(String(ENDPOINT_STAT_BUCKETS))}
        and cardinality(${t.timeToFirstTokenMs}) = ${sql.raw(String(ENDPOINT_STAT_BUCKETS))}
        and cardinality(${t.throughput}) = ${sql.raw(String(ENDPOINT_STAT_BUCKETS))}`,
    ),
  ],
);

/**
 * Where the statistics job stands. A single row (id = 1), seeded by migration
 * 0046.
 *
 * - filledThrough: every hour before it has been read from the gateway at
 *   least once after it ended. Null: the job has not run.
 * - The bucket bounds the gateway answered with (upper bounds, one fewer than
 *   buckets; the last bucket has none). They are the meaning of every
 *   histogram stored: if the gateway ever answers with other bounds the job
 *   stops instead of mixing two scales in one table.
 */
export const endpointStatState = pgTable(
  "endpoint_stat_state",
  {
    id: smallint().primaryKey().default(1),
    filledThrough: at(),
    latencyBoundsMs: doublePrecision().array(),
    throughputBounds: doublePrecision().array(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("endpoint_stat_state_single_row", sql`${t.id} = 1`),
    check(
      "endpoint_stat_state_bounds",
      sql`(${t.latencyBoundsMs} is null and ${t.throughputBounds} is null)
        or (cardinality(${t.latencyBoundsMs}) = ${sql.raw(String(ENDPOINT_STAT_BUCKETS - 1))}
          and cardinality(${t.throughputBounds}) = ${sql.raw(String(ENDPOINT_STAT_BUCKETS - 1))})`,
    ),
  ],
);

/** A ceiling against a typo on the least number of answered calls a figure needs. */
export const MAX_MIN_CALLS_FOR_STATS = 1_000_000;
/** Ceilings against a typo on the free-model settings (SPEC C3). */
export const MAX_FREE_DAILY_REQUESTS = 1_000_000;
/** A ceiling against a typo for the free requests an account may make a minute. */
export const MAX_FREE_REQUESTS_PER_MINUTE = 10_000;
export const MAX_FREE_OUTPUT_TOKENS = 1_000_000;
export const MAX_FREE_BOUGHT_THRESHOLD_MICRO_SAR = 4_000_000_000_000;

/**
 * What staff set about the catalog's figures (SPEC rule 6). A single row
 * (id = 1), seeded by migration 0046; each change is recorded in
 * catalog_settings_change.
 *
 * - minCallsForStats: a performance or price figure is shown only when at
 *   least this many answered calls are behind it; below it the page says
 *   there is not enough data, as a figure from three calls would mislead.
 * - isTrafficPublic: whether a model's token volume and each endpoint's
 *   share of it are shown to visitors. Off to start with (owner, 2026-11-28).
 */
export const catalogSettings = pgTable(
  "catalog_settings",
  {
    id: smallint().primaryKey().default(1),
    minCallsForStats: integer().notNull().default(20),
    isTrafficPublic: boolean().notNull().default(false),
    /**
     * Free models (SPEC C3, PLANS-03, D8; owner, 2026-11-29). A free model is
     * one staff mark free (`catalog_model.is_free`) whose price in force is 0;
     * every free request is the platform's cost. Off: free models are hidden
     * and refused (the free half of BILL-16). Each account may make
     * `freeDailyRequests` free requests a UTC day, `freeDailyRequestsBought`
     * once it has bought `freeBoughtThresholdMicroSar` of credit (paid
     * top-ups net of refunds), and a free request's reply is capped at
     * `freeMaxOutputTokens`. Started as OpenRouter's: 50, 1,000, USD 10.
     */
    isFreeModelsEnabled: boolean().notNull().default(true),
    freeDailyRequests: integer().notNull().default(50),
    freeDailyRequestsBought: integer().notNull().default(1000),
    /**
     * The free-model requests any account may make a minute, beside the
     * day's (docs/platform/plans/openrouter-alignment.md, row 10). Started
     * as OpenRouter's: 20.
     */
    freeRequestsPerMinute: integer().notNull().default(20),
    freeBoughtThresholdMicroSar: bigint({ mode: "number" })
      .notNull()
      .default(37_500_000),
    freeMaxOutputTokens: integer().notNull().default(4096),
    /**
     * The most input a free request may carry, in tokens as the credits
     * plugin estimates them (its bytes over the configured bytes per token);
     * with the output cap and one answer per request, it bounds what a free
     * request costs the platform.
     */
    freeMaxInputTokens: integer().notNull().default(8192),
    /**
     * The fewest bytes a second of audio can take in any format a provider accepts (C8): a file
     * to transcribe is held for at most its bytes over this many seconds, as no duration its
     * headers claim can be trusted. 750 is Opus at 6 kbps, the lowest common bitrate; a WAV file
     * is timed exactly from its own format instead.
     */
    transcriptionMinBytesPerSecond: integer().notNull().default(750),
    /**
     * Batches (C8): how long a batch's hold lasts, in hours (it settles when the provider has
     * finished, within its 24-hour window and the polls after it); the most requests one batch may
     * carry; and how many days its prompts and results are kept at the provider before they are
     * deleted, unless the customer deletes the batch first (OpenRouter keeps them 30 days).
     */
    batchHoldHours: integer().notNull().default(48),
    batchMaxRequests: integer().notNull().default(50_000),
    batchKeepDays: integer().notNull().default(30),
    /** How long a video's hold lasts, in hours: it settles when the provider has made it (C8). */
    videoHoldHours: integer().notNull().default(24),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check("catalog_settings_single_row", sql`${t.id} = 1`),
    check(
      "catalog_settings_transcription_min_bytes_per_second_range",
      sql`${t.transcriptionMinBytesPerSecond} between 1 and ${sql.raw(String(MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND))}`,
    ),
    check(
      "catalog_settings_batch_hold_hours_range",
      sql`${t.batchHoldHours} between 25 and ${sql.raw(String(MAX_BATCH_HOLD_HOURS))}`,
    ),
    check(
      "catalog_settings_batch_max_requests_range",
      sql`${t.batchMaxRequests} between 1 and ${sql.raw(String(MAX_BATCH_REQUESTS))}`,
    ),
    check(
      "catalog_settings_video_hold_hours_range",
      sql`${t.videoHoldHours} between 1 and ${sql.raw(String(MAX_BATCH_HOLD_HOURS))}`,
    ),
    check(
      "catalog_settings_batch_keep_days_range",
      sql`${t.batchKeepDays} between 1 and ${sql.raw(String(MAX_BATCH_KEEP_DAYS))}`,
    ),
    check(
      "catalog_settings_min_calls_range",
      sql`${t.minCallsForStats} between 1 and ${sql.raw(String(MAX_MIN_CALLS_FOR_STATS))}`,
    ),
    check(
      "catalog_settings_free_models",
      sql`${t.freeDailyRequests} between 0 and ${sql.raw(String(MAX_FREE_DAILY_REQUESTS))}
        and ${t.freeDailyRequestsBought} between ${t.freeDailyRequests} and ${sql.raw(String(MAX_FREE_DAILY_REQUESTS))}
        and ${t.freeBoughtThresholdMicroSar} between 0 and ${sql.raw(String(MAX_FREE_BOUGHT_THRESHOLD_MICRO_SAR))}
        and ${t.freeMaxOutputTokens} between 1 and ${sql.raw(String(MAX_FREE_OUTPUT_TOKENS))}
        and ${t.freeMaxInputTokens} between 1 and ${sql.raw(String(MAX_FREE_OUTPUT_TOKENS))}`,
    ),
    check(
      "catalog_settings_free_requests_per_minute_range",
      sql`${t.freeRequestsPerMinute} between 1 and ${sql.raw(String(MAX_FREE_REQUESTS_PER_MINUTE))}`,
    ),
  ],
);

/** Append-only: a trigger rejects UPDATE and DELETE, as for key_settings_change. */
export const catalogSettingsChange = pgTable("catalog_settings_change", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  before: jsonb().$type<Record<string, unknown>>().notNull(),
  after: jsonb().$type<Record<string, unknown>>().notNull(),
  changedBy: text().notNull(),
  changedAt: at().notNull().defaultNow(),
});

export type SelectModelEndpointStatHourly =
  typeof modelEndpointStatHourly.$inferSelect;

/*
 * The catalog's record of each model (docs/platform/plans/catalog-foundation.md,
 * SPEC B1, CAT-10, ROUTE-01): what staff say about a model, whether it is on
 * offer, and which gateway (provider, model) pairs serve it.
 */

/** Where a model is: drafts and hidden models are neither listed nor served. */
export const CATALOG_MODEL_STATUSES = ["draft", "published", "hidden"] as const;
export type CatalogModelStatus = (typeof CATALOG_MODEL_STATUSES)[number];

/** What goes into a model, as OpenRouter's input modalities. */
export const CATALOG_INPUT_MODALITIES = [
  "text",
  "image",
  "audio",
  "video",
  "file",
] as const;
export type CatalogInputModality = (typeof CATALOG_INPUT_MODALITIES)[number];

/** What comes out of a model. */
export const CATALOG_OUTPUT_MODALITIES = [
  "text",
  "image",
  "audio",
  "video",
  "embeddings",
] as const;
export type CatalogOutputModality = (typeof CATALOG_OUTPUT_MODALITIES)[number];

/** What a model's price is counted in (docs/platform/plans/model-page.md, request types). */
export const CATALOG_PRICE_UNITS = [
  "tokens",
  "characters",
  "seconds",
  "items",
] as const;
export type CatalogPriceUnit = (typeof CATALOG_PRICE_UNITS)[number];

/** Ceilings against a typo; the longest model id the gateway lists today is under 100. */
export const MAX_CATALOG_MODEL_ID_LENGTH = 200;
export const MAX_CATALOG_MODEL_NAME_LENGTH = 200;
export const MAX_CATALOG_MODEL_DESCRIPTION_LENGTH = 4000;

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

const asTextArray = (values: readonly string[]) =>
  sql.raw(`array[${values.map((value) => `'${value}'`).join(", ")}]::text[]`);

/**
 * One model on the catalog, under the id customers send (`openai/gpt-4o`). The
 * part before the slash is who made the model, which is also the provider for
 * a model served by its maker; a model served by another provider later keeps
 * its maker's id, and `catalog_model_endpoint` says who serves it.
 *
 * A model the gateway starts listing gets a draft row; staff describe it and
 * publish it. Only published models are listed and served: publication writes
 * the provider keys' model allowlists in the gateway. Each change is in
 * catalog_model_change.
 */
export const catalogModel = pgTable(
  "catalog_model",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    description: text().notNull().default(""),
    inputModalities: text()
      .array()
      .$type<CatalogInputModality[]>()
      .notNull()
      .default(sql`array['text']::text[]`),
    outputModalities: text()
      .array()
      .$type<CatalogOutputModality[]>()
      .notNull()
      .default(sql`array['text']::text[]`),
    /** The day the maker released it; null: not known. */
    releasedOn: date({ mode: "string" }),
    priceUnit: text().$type<CatalogPriceUnit>().notNull().default("tokens"),
    status: text().$type<CatalogModelStatus>().notNull().default("draft"),
    /**
     * Staff offer it free (SPEC C3, D8). It is free only while its price in
     * force is also 0: a mark on a priced model charges it as usual, and a
     * price of 0 without the mark is refused, so a mistyped price never gives
     * a model away.
     */
    isFree: boolean().notNull().default(false),
    /**
     * Staff set the modalities by hand. Until then they follow what the
     * providers that serve the model say (the gateway's datasheet), kept up to
     * date by the catalog sync (owner, 2026-11-29).
     */
    modalitiesByStaff: boolean().notNull().default(false),
    /**
     * Staff wrote the name, or the description, by hand. Until then each follows
     * what the model's provider says in its own list of models, kept up to date
     * by the catalog sync, published or not (owner, 2026-12-02).
     */
    nameByStaff: boolean().notNull().default(false),
    descriptionByStaff: boolean().notNull().default(false),
    /**
     * The day it is scheduled to be retired (CAT-15), as OpenRouter's
     * `expiration_date`: a notice to customers. Nothing happens by itself on
     * the day; staff unpublish the model (owner, 2026-11-30). Null: none.
     */
    retiresOn: date({ mode: "string" }),
    /** What to move to: another catalog model, named in the notice. Only with a date. */
    replacementModelId: text(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
    /** Who last changed it; null: the catalog sync made it. */
    updatedBy: text(),
  },
  (t) => [
    index("catalog_model_status_idx").on(t.status),
    check(
      "catalog_model_id",
      sql`char_length(${t.id}) between 3 and ${sql.raw(String(MAX_CATALOG_MODEL_ID_LENGTH))} and ${t.id} ~ '^[^/[:space:]]+/[^[:space:]]+$'`,
    ),
    check(
      "catalog_model_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_CATALOG_MODEL_NAME_LENGTH))}`,
    ),
    check(
      "catalog_model_description",
      sql`char_length(${t.description}) <= ${sql.raw(String(MAX_CATALOG_MODEL_DESCRIPTION_LENGTH))}`,
    ),
    check(
      "catalog_model_modalities",
      sql`cardinality(${t.inputModalities}) between 1 and ${sql.raw(String(CATALOG_INPUT_MODALITIES.length))}
        and ${t.inputModalities} <@ ${asTextArray(CATALOG_INPUT_MODALITIES)}
        and cardinality(${t.outputModalities}) between 1 and ${sql.raw(String(CATALOG_OUTPUT_MODALITIES.length))}
        and ${t.outputModalities} <@ ${asTextArray(CATALOG_OUTPUT_MODALITIES)}`,
    ),
    check(
      "catalog_model_replacement",
      sql`${t.replacementModelId} is null or (${t.retiresOn} is not null and ${t.replacementModelId} <> ${t.id})`,
    ),
    check(
      "catalog_model_price_unit",
      sql`${t.priceUnit} in (${inList(CATALOG_PRICE_UNITS)})`,
    ),
    check(
      "catalog_model_status",
      sql`${t.status} in (${inList(CATALOG_MODEL_STATUSES)})`,
    ),
  ],
);

/**
 * A gateway (provider, model) pair that serves a catalog model: one row per
 * model today, several once a model has more than one provider (stage 5 of
 * docs/platform/plans/model-page.md). A pair serves one catalog model, which
 * is what lets the credits plugin decide per request whether it is on offer.
 */
/** Output tokens per generated image: a ceiling against a typo, not a business rule. */
export const MAX_IMAGE_OUTPUT_TOKENS = 1_000_000;
/** Bytes per second of audio: a ceiling against a typo (uncompressed 48 kHz stereo is 192,000). */
export const MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND = 1_000_000;
/** Hours a batch's hold lasts: a ceiling against a typo (a month); at least 25, past the 24-hour window. */
export const MAX_BATCH_HOLD_HOURS = 720;
/** Requests in one batch: a ceiling against a typo. */
export const MAX_BATCH_REQUESTS = 1_000_000;
/** Seconds of one video: a ceiling against a typo (ten minutes). */
export const MAX_VIDEO_SECONDS = 600;
/** Days a batch's prompts and results are kept at the provider: a ceiling against a typo. */
export const MAX_BATCH_KEEP_DAYS = 365;
/** Seconds of speech per 1,000 characters: a ceiling against a typo (an hour). */
export const MAX_SPEECH_SECONDS_PER_1K_CHARS = 3_600;

export const catalogModelEndpoint = pgTable(
  "catalog_model_endpoint",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    modelId: text()
      .notNull()
      .references(() => catalogModel.id, { onDelete: "cascade" }),
    /** The gateway's provider name. */
    provider: text().notNull(),
    /** The model as that provider names it in the gateway. */
    providerModel: text().notNull(),
    /**
     * The most output tokens one generated image can be, set by staff for an image model the
     * provider prices by tokens (OpenAI's gpt-image-2, for one): the credits plugin holds for that
     * many per image, and refuses the model's images while it is not set (ADR 0009, C8).
     */
    imageOutputTokensMax: integer(),
    /**
     * The same for a request that asks for low or for medium quality, at any size: held instead
     * of the maximum, which then covers every other quality (high, max, auto, or none given).
     */
    imageOutputTokensLow: integer(),
    imageOutputTokensMedium: integer(),
    /**
     * The most input tokens one reference image of an edit can be, for a model the provider
     * prices input images by tokens: the credits plugin holds that many for each reference image,
     * and refuses the model's edits while it is not set (C8).
     */
    imageInputTokensMax: integer(),
    /**
     * For a speech model whose provider prices its output audio (by audio tokens, or by seconds):
     * the most output tokens and seconds 1,000 characters of input can make, set by staff from
     * measured speech. The credits plugin holds that much, scaled for a slower speed, and refuses
     * the model's speech while the figure its price needs is not set (C8).
     */
    speechOutputTokensPer1kChars: integer("speech_output_tokens_per_1k_chars"),
    speechSecondsPer1kChars: integer("speech_seconds_per_1k_chars"),
    /**
     * For a transcription model the provider prices by tokens: the most audio input and text
     * output tokens a minute of audio makes, set by staff from measured transcriptions. Without
     * them such a model is refused (C8).
     */
    transcriptionAudioTokensPerMinute: integer(),
    transcriptionOutputTokensPerMinute: integer(),
    /**
     * For a video model (C8, docs/platform/plans/videos.md): the durations in seconds and the sizes
     * (`WIDTHxHEIGHT`) its videos may be made in, the first of each the default, set by staff from
     * the provider's documented options and the rows its prices are in. A request outside them is
     * refused and one that names none is sent the defaults, so the hold prices what runs. While
     * either is not set, the model's videos are refused.
     */
    videoDurations: integer().array(),
    videoSizes: text().array(),
    createdAt: at().notNull().defaultNow(),
    createdBy: text(),
  },
  (t) => [
    index("catalog_model_endpoint_model_idx").on(t.modelId),
    unique("catalog_model_endpoint_pair_unique").on(
      t.provider,
      t.providerModel,
    ),
    check(
      "catalog_model_endpoint_image_output_tokens_max_range",
      sql`${t.imageOutputTokensMax} is null or ${t.imageOutputTokensMax} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))}`,
    ),
    check(
      "catalog_model_endpoint_image_output_tokens_by_quality",
      sql`(${t.imageInputTokensMax} is null or ${t.imageInputTokensMax} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})
        and (${t.imageOutputTokensLow} is null or ${t.imageOutputTokensLow} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})
        and (${t.imageOutputTokensMedium} is null or ${t.imageOutputTokensMedium} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})`,
    ),
    check(
      "catalog_model_endpoint_speech_per_1k_chars",
      sql`(${t.speechOutputTokensPer1kChars} is null or ${t.speechOutputTokensPer1kChars} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})
        and (${t.speechSecondsPer1kChars} is null or ${t.speechSecondsPer1kChars} between 1 and ${sql.raw(String(MAX_SPEECH_SECONDS_PER_1K_CHARS))})`,
    ),
    check(
      "catalog_model_endpoint_transcription_tokens_per_minute",
      sql`(${t.transcriptionAudioTokensPerMinute} is null or ${t.transcriptionAudioTokensPerMinute} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})
        and (${t.transcriptionOutputTokensPerMinute} is null or ${t.transcriptionOutputTokensPerMinute} between 1 and ${sql.raw(String(MAX_IMAGE_OUTPUT_TOKENS))})`,
    ),
    check(
      "catalog_model_endpoint_video_options",
      sql`(${t.videoDurations} is null or (cardinality(${t.videoDurations}) between 1 and 20
          and 0 < all(${t.videoDurations}) and ${sql.raw(String(MAX_VIDEO_SECONDS))} >= all(${t.videoDurations})))
        and (${t.videoSizes} is null or cardinality(${t.videoSizes}) between 1 and 20)`,
    ),
    check(
      "catalog_model_endpoint_names",
      sql`char_length(${t.provider}) between 1 and ${sql.raw(String(MAX_CATALOG_MODEL_ID_LENGTH))}
        and char_length(${t.providerModel}) between 1 and ${sql.raw(String(MAX_CATALOG_MODEL_ID_LENGTH))}`,
    ),
  ],
);

/**
 * What changed in a model's record, by whom: `before` is null when the row was
 * made. Append-only: a trigger rejects UPDATE and DELETE, as for key_settings_change.
 * Not tied to catalog_model by a foreign key, so the history outlives the row.
 */
export const catalogModelChange = pgTable(
  "catalog_model_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    modelId: text().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>().notNull(),
    /** Null: the catalog sync made the change. */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [index("catalog_model_change_model_idx").on(t.modelId, t.changedAt)],
);

export type SelectCatalogModel = typeof catalogModel.$inferSelect;
export type SelectCatalogModelEndpoint =
  typeof catalogModelEndpoint.$inferSelect;
export type SelectCatalogModelChange = typeof catalogModelChange.$inferSelect;

/**
 * Models a user pinned in the catalog (SPEC CAT-06): their own, kept across
 * sign-outs and devices, shown first and behind the "pinned only" filter. A
 * pin of a model that is no longer offered stays and simply matches nothing.
 */
export const catalogPin = pgTable(
  "catalog_pin",
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    modelId: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.modelId] }),
    check(
      "catalog_pin_model_id",
      sql`char_length(${t.modelId}) between 3 and 200`,
    ),
  ],
);

/**
 * Apps that call models (stage 8 of docs/platform/plans/model-page.md). An
 * app is the origin of the HTTP-Referer its requests send, which the gateway
 * cuts to scheme and host. It is shown publicly only once staff approve it
 * under a display name they set (owner, 2026-11-29): X-Title is free text
 * anyone can send, so it is kept only as a suggestion. The statistics job
 * adds an origin as pending the first time it appears.
 */
export const CATALOG_APP_STATUSES = ["pending", "approved", "hidden"] as const;
export type CatalogAppStatus = (typeof CATALOG_APP_STATUSES)[number];
/** As the gateway caps the origin and the title (plugins/logging/attribution.go). */
export const MAX_CATALOG_APP_ORIGIN_LENGTH = 255;
export const MAX_CATALOG_APP_TITLE_LENGTH = 128;
export const MAX_CATALOG_APP_NAME_LENGTH = 80;

export const catalogApp = pgTable(
  "catalog_app",
  {
    origin: text().primaryKey(),
    /** A recent X-Title the app sent; empty when none. */
    suggestedTitle: text().notNull().default(""),
    /** Set by staff; required to approve. */
    displayName: text(),
    status: text().$type<CatalogAppStatus>().notNull().default("pending"),
    firstSeenAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
    /** Who last changed it; null: the statistics job added it. */
    updatedBy: text(),
  },
  (t) => [
    index("catalog_app_status_idx").on(t.status),
    check(
      "catalog_app_origin",
      sql`char_length(${t.origin}) <= ${sql.raw(String(MAX_CATALOG_APP_ORIGIN_LENGTH))} and ${t.origin} ~ '^https?://[^/[:space:]@]+$'`,
    ),
    check(
      "catalog_app_suggested_title",
      sql`char_length(${t.suggestedTitle}) <= ${sql.raw(String(MAX_CATALOG_APP_TITLE_LENGTH))}`,
    ),
    check(
      "catalog_app_display_name",
      sql`${t.displayName} is null or char_length(${t.displayName}) between 1 and ${sql.raw(String(MAX_CATALOG_APP_NAME_LENGTH))}`,
    ),
    check(
      "catalog_app_status",
      sql`${t.status} in (${inList(CATALOG_APP_STATUSES)}) and (${t.status} <> 'approved' or ${t.displayName} is not null)`,
    ),
  ],
);

/**
 * Each app's answered calls on a gateway (provider, model) per UTC hour, as
 * the gateway sums them (`apps` of GET /api/logs/endpoints/hourly). The
 * statistics job replaces whole hours, as for the endpoint statistics.
 */
export const modelAppStatHourly = pgTable(
  "model_app_stat_hourly",
  {
    hour: at().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    origin: text().notNull(),
    requests: count(),
    /** Prompt and completion tokens. */
    tokens: count(),
  },
  (t) => [
    primaryKey({ columns: [t.hour, t.provider, t.model, t.origin] }),
    // a model's page reads its apps over a window
    index("model_app_stat_hourly_model_hour_idx").on(
      t.provider,
      t.model,
      t.hour,
    ),
    check(
      "model_app_stat_hourly_on_the_hour",
      sql`date_trunc('hour', ${t.hour}) = ${t.hour}`,
    ),
    check(
      "model_app_stat_hourly_counts",
      sql`${t.requests} >= 0 and ${t.tokens} >= 0`,
    ),
  ],
);

/**
 * A provider as the catalog shows it (SPEC C10, docs/platform/plans/providers.md):
 * what staff say about the provider itself, keyed by the gateway's provider
 * name. Its data terms are not here: they are per key, in `provider_endpoint`.
 * A provider with no row is shown under its gateway name; staff's first save
 * makes the row.
 */
export const MAX_CATALOG_PROVIDER_ID_LENGTH = 64;
export const MAX_CATALOG_PROVIDER_NAME_LENGTH = 80;
export const MAX_CATALOG_PROVIDER_DESCRIPTION_LENGTH = 1000;
export const MAX_CATALOG_PROVIDER_URL_LENGTH = 500;
/** A logo's ceiling: a logo is small, and the bytes are served from the database. */
export const MAX_CATALOG_PROVIDER_LOGO_BYTES = 200 * 1024;
export const CATALOG_PROVIDER_LOGO_TYPES = [
  "image/png",
  "image/webp",
  "image/svg+xml",
] as const;
export type CatalogProviderLogoType =
  (typeof CATALOG_PROVIDER_LOGO_TYPES)[number];

export const catalogProvider = pgTable(
  "catalog_provider",
  {
    /** The gateway's provider name (`openai`). */
    id: text().primaryKey(),
    displayName: text().notNull(),
    description: text().notNull().default(""),
    /** Where the provider is based: an ISO 3166-1 alpha-2 code; null: not known. */
    headquarters: text(),
    termsUrl: text(),
    privacyUrl: text(),
    /** Customers may bring their own key for it (C7); not shown before BYOK ships. */
    acceptsByok: boolean().notNull().default(false),
    /** The current logo's SHA-256 (hex), in its URL so a new logo is never served from a cache; null: none. */
    logoHash: text(),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text().notNull(),
  },
  (t) => [
    check(
      "catalog_provider_id",
      sql`char_length(${t.id}) between 1 and ${sql.raw(String(MAX_CATALOG_PROVIDER_ID_LENGTH))} and ${t.id} !~ '[/[:space:]]'`,
    ),
    check(
      "catalog_provider_fields",
      sql`char_length(${t.displayName}) between 1 and ${sql.raw(String(MAX_CATALOG_PROVIDER_NAME_LENGTH))}
        and char_length(${t.description}) <= ${sql.raw(String(MAX_CATALOG_PROVIDER_DESCRIPTION_LENGTH))}
        and (${t.headquarters} is null or ${t.headquarters} ~ '^[A-Z]{2}$')
        and (${t.termsUrl} is null or (${t.termsUrl} ~ '^https://' and char_length(${t.termsUrl}) <= ${sql.raw(String(MAX_CATALOG_PROVIDER_URL_LENGTH))}))
        and (${t.privacyUrl} is null or (${t.privacyUrl} ~ '^https://' and char_length(${t.privacyUrl}) <= ${sql.raw(String(MAX_CATALOG_PROVIDER_URL_LENGTH))}))
        and (${t.logoHash} is null or ${t.logoHash} ~ '^[0-9a-f]{64}$')`,
    ),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/** A provider's logo, apart from its profile so lists never read the bytes. */
export const catalogProviderLogo = pgTable(
  "catalog_provider_logo",
  {
    providerId: text()
      .primaryKey()
      .references(() => catalogProvider.id, { onDelete: "cascade" }),
    /** Taken from the bytes, never from what the uploader said. */
    contentType: text().$type<CatalogProviderLogoType>().notNull(),
    bytes: bytea().notNull(),
    hash: text().notNull(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    check(
      "catalog_provider_logo_fields",
      sql`${t.contentType} in (${sql.raw(CATALOG_PROVIDER_LOGO_TYPES.map((type) => `'${type}'`).join(", "))})
        and octet_length(${t.bytes}) between 1 and ${sql.raw(String(MAX_CATALOG_PROVIDER_LOGO_BYTES))}
        and ${t.hash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/**
 * What changed in a provider's profile, by whom (a logo as its hash, never its
 * bytes). Append-only: a trigger rejects UPDATE and DELETE, as for catalog_model_change.
 */
export const catalogProviderChange = pgTable(
  "catalog_provider_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    providerId: text().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>().notNull(),
    changedBy: text().notNull(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("catalog_provider_change_provider_idx").on(t.providerId, t.changedAt),
  ],
);
