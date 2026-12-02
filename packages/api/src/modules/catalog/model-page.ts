import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from "@workspace/db";
import {
  catalogModel,
  catalogModelEndpoint,
  catalogProvider,
  catalogSettings,
  endpointStatState,
  modelEndpointStatHourly,
  modelPrice,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { toVersion } from "../model-prices/prices";
import { providerLogoUrl } from "../providers";
import { listPublicModels, outputUsdOf } from "../v1/models";
import { topAppsForModel } from "./apps";
import { listMediaModels } from "./list";
import { quantile } from "./quantile";

import type { PublicModel } from "../v1/models";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The model page's figures (docs/platform/plans/model-page.md, stage 2; SPEC
 * CAT-08, CAT-09, CAT-11, CAT-12, API-03). Every number comes from the hourly
 * statistics, the price table or the catalog record; a figure over too few
 * answered calls is null, never estimated.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How far back the charts reach. */
export const MODEL_PAGE_DAYS = 30;
/** The window of the providers table's latency, throughput and uptime, as OpenRouter's. */
const SUMMARY_DAYS = 3;

const addCounts = (into: number[], from: readonly number[]) => {
  for (let i = 0; i < from.length; i++) {
    into[i] = (into[i] ?? 0) + (from[i] ?? 0);
  }
};

interface Totals {
  attempts: number;
  succeeded: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedReadTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  toolCallsChecked: number;
  toolCallsInvalid: number;
  structuredChecked: number;
  structuredInvalid: number;
  timeToFirstTokenMs: number[];
  latencyMs: number[];
  throughput: number[];
}

const emptyTotals = (): Totals => ({
  attempts: 0,
  succeeded: 0,
  promptTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
  cachedReadTokens: 0,
  inputCostUsd: 0,
  outputCostUsd: 0,
  toolCallsChecked: 0,
  toolCallsInvalid: 0,
  structuredChecked: 0,
  structuredInvalid: 0,
  timeToFirstTokenMs: [],
  latencyMs: [],
  throughput: [],
});

type StatRow = typeof modelEndpointStatHourly.$inferSelect;

const add = (totals: Totals, row: StatRow) => {
  totals.attempts += row.attempts;
  totals.succeeded += row.succeeded;
  totals.promptTokens += row.promptTokens;
  totals.completionTokens += row.completionTokens;
  totals.reasoningTokens += row.reasoningTokens;
  totals.cachedReadTokens += row.cachedReadTokens;
  totals.inputCostUsd += row.inputCostUsd;
  totals.outputCostUsd += row.outputCostUsd;
  totals.toolCallsChecked += row.toolCallsChecked;
  totals.toolCallsInvalid += row.toolCallsInvalid;
  totals.structuredChecked += row.structuredChecked;
  totals.structuredInvalid += row.structuredInvalid;
  addCounts(totals.timeToFirstTokenMs, row.timeToFirstTokenMs);
  addCounts(totals.latencyMs, row.latencyMs);
  addCounts(totals.throughput, row.throughput);
};

/** USD per token to SAR per 1M tokens, at the catalog's rate. */
const perMillionSar = (usdPerToken: number | null, rate: number) =>
  usdPerToken === null ? null : usdPerToken * rate * 1_000_000;

const rateOf = (value: string | null) =>
  value === null ? null : Number(value);

export interface FigureContext {
  minCalls: number;
  latencyBounds: readonly number[];
  throughputBounds: readonly number[];
  rate: number;
}

/** The figures of some attempts, each null below the staff's minimum of answered calls. */
export const figuresOf = (totals: Totals, context: FigureContext) => {
  const enoughAnswers = totals.succeeded >= context.minCalls;
  const enoughAttempts = totals.attempts >= context.minCalls;
  return {
    attempts: totals.attempts,
    succeeded: totals.succeeded,
    /** Median time to first token, ms. */
    latencyMs: enoughAnswers
      ? quantile(totals.timeToFirstTokenMs, context.latencyBounds, 0.5)
      : null,
    /** Median time to the whole answer, ms. */
    endToEndMs: enoughAnswers
      ? quantile(totals.latencyMs, context.latencyBounds, 0.5)
      : null,
    /** Median tokens per second. */
    throughput: enoughAnswers
      ? quantile(totals.throughput, context.throughputBounds, 0.5)
      : null,
    /** Share of attempts answered, 0 to 1. */
    uptime: enoughAttempts ? totals.succeeded / totals.attempts : null,
    /** Cached prompt tokens over prompt tokens, 0 to 1. */
    cacheHitRate:
      enoughAnswers && totals.promptTokens > 0
        ? totals.cachedReadTokens / totals.promptTokens
        : null,
    /** What was actually paid per 1M tokens, SAR: cost over tokens. */
    effectiveInputSarPerMillion:
      enoughAnswers && totals.promptTokens > 0
        ? perMillionSar(totals.inputCostUsd / totals.promptTokens, context.rate)
        : null,
    effectiveOutputSarPerMillion:
      enoughAnswers && totals.completionTokens > 0
        ? perMillionSar(
            totals.outputCostUsd / totals.completionTokens,
            context.rate,
          )
        : null,
    /**
     * Malformed tool calls over the answered calls that made one (stage 8),
     * 0 to 1; the minimum counts the calls that could fail, not all calls.
     */
    toolCallErrorRate:
      totals.toolCallsChecked >= context.minCalls
        ? totals.toolCallsInvalid / totals.toolCallsChecked
        : null,
    /** Replies that did not parse over the answered calls that asked for JSON. */
    structuredOutputErrorRate:
      totals.structuredChecked >= context.minCalls
        ? totals.structuredInvalid / totals.structuredChecked
        : null,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    reasoningTokens: totals.reasoningTokens,
  };
};

export type Figures = ReturnType<typeof figuresOf>;

/** One endpoint: keys of the same provider, model and tier are one. */
const keyOf = (row: { provider: string; model: string; serviceTier: string }) =>
  JSON.stringify([row.provider, row.model, row.serviceTier]);

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Everything the model page shows, or undefined for a model not on offer.
 * `now` and `gateway` are for tests.
 */
export const getModelPage = async (
  id: string,
  { now = new Date(), gateway }: { now?: Date; gateway?: GatewayClient } = {},
) => {
  const { data } = await listPublicModels(gateway, now.getTime());
  // a speech, transcription or video model is not on the general list: it has rates of its own
  const media = data.some((model) => model.id === id)
    ? undefined
    : (await listMediaModels(gateway, now.getTime())).find(
        (model) => model.id === id,
      );
  // in the general shape, so the page reads one: no context, no token prices (its rates are apart)
  const offered: PublicModel | undefined = media
    ? {
        id,
        name: media.name,
        description: media.description,
        created: media.created,
        context_length: null,
        architecture: {
          modality: null,
          input_modalities: media.inputModalities,
          output_modalities: media.outputModalities,
          tokenizer: null,
        },
        pricing: { prompt: "0", completion: "0" },
        pricing_sar: { prompt: "0", completion: "0" },
        usd_to_sar_rate: media.usdToSarRate,
        top_provider: { context_length: null, max_completion_tokens: null },
        is_free: false,
        // set from its record below
        expiration_date: null,
        replacement_model: null,
      }
    : data.find((model) => model.id === id);
  if (!offered) {
    return undefined;
  }
  const rate = Number(offered.usd_to_sar_rate);

  const [[record], endpoints, [settings], [state]] = await Promise.all([
    db
      .select({
        releasedOn: catalogModel.releasedOn,
        priceUnit: catalogModel.priceUnit,
        retiresOn: catalogModel.retiresOn,
        replacementModelId: catalogModel.replacementModelId,
      })
      .from(catalogModel)
      .where(eq(catalogModel.id, id)),
    db
      .select({
        provider: catalogModelEndpoint.provider,
        providerModel: catalogModelEndpoint.providerModel,
      })
      .from(catalogModelEndpoint)
      .where(eq(catalogModelEndpoint.modelId, id)),
    db
      .select({
        minCalls: catalogSettings.minCallsForStats,
        isTrafficPublic: catalogSettings.isTrafficPublic,
      })
      .from(catalogSettings),
    db
      .select({
        latencyBounds: endpointStatState.latencyBoundsMs,
        throughputBounds: endpointStatState.throughputBounds,
      })
      .from(endpointStatState),
  ]);
  const context: FigureContext = {
    minCalls: settings?.minCalls ?? 20,
    latencyBounds: state?.latencyBounds ?? [],
    throughputBounds: state?.throughputBounds ?? [],
    rate,
  };

  const since = new Date(
    Math.floor(now.getTime() / DAY_MS) * DAY_MS -
      (MODEL_PAGE_DAYS - 1) * DAY_MS,
  );
  const servedBy = endpoints.map((endpoint) =>
    and(
      eq(modelEndpointStatHourly.provider, endpoint.provider),
      eq(modelEndpointStatHourly.model, endpoint.providerModel),
    ),
  );
  const [stats, priceRows] = endpoints.length
    ? await Promise.all([
        db
          .select()
          .from(modelEndpointStatHourly)
          .where(
            and(
              gte(modelEndpointStatHourly.hour, since),
              lt(modelEndpointStatHourly.hour, now),
              or(...servedBy),
            ),
          )
          .orderBy(asc(modelEndpointStatHourly.hour)),
        db
          .select()
          .from(modelPrice)
          .where(
            and(
              isNull(modelPrice.providerKeyId),
              lt(modelPrice.effectiveFrom, now),
              or(
                ...endpoints.map((endpoint) =>
                  and(
                    eq(modelPrice.provider, endpoint.provider),
                    sql`lower(${modelPrice.model}) = lower(${endpoint.providerModel})`,
                  ),
                ),
              ),
            ),
          )
          .orderBy(asc(modelPrice.effectiveFrom), asc(modelPrice.id)),
      ])
    : [[], []];

  // one row per (provider, the provider's model, service tier): keys of the same tier are one endpoint
  const summaryFrom = new Date(now.getTime() - SUMMARY_DAYS * DAY_MS);
  const byEndpoint = new Map<
    string,
    {
      provider: string;
      model: string;
      serviceTier: string;
      summary: Totals;
      days: Map<string, Totals>;
    }
  >();
  for (const endpoint of endpoints) {
    byEndpoint.set(
      keyOf({
        provider: endpoint.provider,
        model: endpoint.providerModel,
        serviceTier: "",
      }),
      {
        provider: endpoint.provider,
        model: endpoint.providerModel,
        serviceTier: "",
        summary: emptyTotals(),
        days: new Map(),
      },
    );
  }
  for (const row of stats) {
    const key = keyOf(row);
    let entry = byEndpoint.get(key);
    if (!entry) {
      entry = {
        provider: row.provider,
        model: row.model,
        serviceTier: row.serviceTier,
        summary: emptyTotals(),
        days: new Map(),
      };
      byEndpoint.set(key, entry);
    }
    if (row.hour >= summaryFrom) {
      add(entry.summary, row);
    }
    const day = dayOf(row.hour);
    const totals = entry.days.get(day) ?? emptyTotals();
    add(totals, row);
    entry.days.set(day, totals);
  }

  const days = Array.from({ length: MODEL_PAGE_DAYS }, (_, i) =>
    dayOf(new Date(since.getTime() + i * DAY_MS)),
  );
  const versionsOf = (provider: string, model: string) =>
    priceRows
      .filter(
        (row) =>
          row.provider === provider &&
          row.model.toLowerCase() === model.toLowerCase(),
      )
      .map(toVersion);

  const endpointsOut = [...byEndpoint.values()].map((entry) => {
    const versions = versionsOf(entry.provider, entry.model);
    const current = versions.at(-1);
    const listed = current && !current.isRemoved ? current : undefined;
    // the listed price on each day: the version in force at its end
    const priceOn = (day: string) => {
      const end = new Date(`${day}T00:00:00Z`).getTime() + DAY_MS;
      const version = [...versions]
        .reverse()
        .find((v) => v.effectiveFrom.getTime() < end);
      return version && !version.isRemoved ? version : undefined;
    };
    return {
      provider: entry.provider,
      providerModel: entry.model,
      serviceTier: entry.serviceTier,
      pricing: {
        inputSarPerMillion: perMillionSar(
          rateOf(listed?.inputUsd ?? null),
          rate,
        ),
        outputSarPerMillion: perMillionSar(
          rateOf(listed ? outputUsdOf(listed) : null),
          rate,
        ),
        cacheReadSarPerMillion: perMillionSar(
          rateOf(listed?.cacheReadUsd ?? null),
          rate,
        ),
        inputUsdPerMillion:
          listed?.inputUsd === null || listed?.inputUsd === undefined
            ? null
            : Number(listed.inputUsd) * 1_000_000,
        outputUsdPerMillion:
          listed && outputUsdOf(listed) !== null
            ? Number(outputUsdOf(listed)) * 1_000_000
            : null,
      },
      summary: figuresOf(entry.summary, context),
      days: days.map((day) => {
        const version = priceOn(day);
        return {
          day,
          listedInputSarPerMillion: perMillionSar(
            rateOf(version?.inputUsd ?? null),
            rate,
          ),
          listedOutputSarPerMillion: perMillionSar(
            rateOf(version?.outputUsd ?? null),
            rate,
          ),
          ...figuresOf(entry.days.get(day) ?? emptyTotals(), context),
        };
      }),
    };
  });

  // the approved apps that call it (stage 8); nothing unapproved leaves topAppsForModel
  const apps = await topAppsForModel({
    endpoints,
    since,
    now,
    isTrafficPublic: settings?.isTrafficPublic ?? false,
  });

  // tokens per day over every endpoint: public only when staff say so
  const activity = settings?.isTrafficPublic
    ? days.map((day) => {
        const totals = emptyTotals();
        for (const entry of byEndpoint.values()) {
          const t = entry.days.get(day);
          if (t) {
            totals.promptTokens += t.promptTokens;
            totals.completionTokens += t.completionTokens;
            totals.reasoningTokens += t.reasoningTokens;
          }
        }
        return {
          day,
          promptTokens: totals.promptTokens,
          completionTokens: totals.completionTokens,
          reasoningTokens: totals.reasoningTokens,
        };
      })
    : null;

  // each provider's name and logo as staff set them (SPEC C10), to link its page
  const providerIds = [...new Set(endpoints.map((e) => e.provider))];
  const profiles = providerIds.length
    ? await db
        .select({
          id: catalogProvider.id,
          name: catalogProvider.displayName,
          logoHash: catalogProvider.logoHash,
        })
        .from(catalogProvider)
        .where(inArray(catalogProvider.id, providerIds))
    : [];
  const profileOf = new Map(profiles.map((p) => [p.id, p]));

  return {
    model: media
      ? {
          ...offered,
          expiration_date: record?.retiresOn ?? null,
          replacement_model: record?.replacementModelId ?? null,
        }
      : offered,
    /** A speech, transcription or video model's kind and rates, and a video model's options. */
    media: media
      ? { ...media.media, durations: media.durations, sizes: media.sizes }
      : null,
    providers: providerIds.map((id) => ({
      id,
      name: profileOf.get(id)?.name ?? id,
      logoUrl: providerLogoUrl(id, profileOf.get(id)?.logoHash ?? null),
    })),
    releasedOn: record?.releasedOn ?? null,
    priceUnit: record?.priceUnit ?? "tokens",
    minCalls: context.minCalls,
    days,
    endpoints: endpointsOut,
    activity,
    apps,
  };
};

export type ModelPage = NonNullable<Awaited<ReturnType<typeof getModelPage>>>;
