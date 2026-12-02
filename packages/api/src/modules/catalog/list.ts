import { and, eq, gte, inArray } from "@workspace/db";
import {
  catalogModel,
  catalogModelEndpoint,
  catalogPin,
  catalogSettings,
  endpointStatState,
  modelEndpointStatHourly,
  providerEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { CATALOG_LIST_TABS } from "../../schema";
import { listAudioModels } from "../v1/audio-models";
import { listOfferedWithKeys } from "../v1/models";
import { listVideoModels } from "../v1/video-models";
import { quantile } from "./quantile";

import type { AudioPricing } from "../v1/audio-models";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The catalog list (docs/platform/plans/model-page.md, stage 9; SPEC CAT-01 to
 * CAT-06): every offered model with what the list searches, filters and sorts
 * on. Figures follow the model page's rules: from the statistics only, null
 * under the staff's minimum of calls.
 */

const DAY_MS = 86_400_000;
/** The window of the latency and throughput sorts, as the providers table's. */
const SUMMARY_DAYS = 3;
/** The window of the token volume shown, when traffic is public. */
const VOLUME_DAYS = 7;

/**
 * What one unit of an audio rate is shown by: tokens and characters by the million, audio by the
 * minute (the price list counts it by the second).
 */
const AUDIO_RATE_SCALE: Record<keyof AudioPricing, number> = {
  input_character: 1_000_000,
  input_second: 60,
  output_second: 60,
  input_audio_token: 1_000_000,
  output_audio_token: 1_000_000,
  prompt: 1_000_000,
  completion: 1_000_000,
};

/** Set on a speech, transcription or video model: its kind and its own rates, each in its unit. */
export interface MediaFigures {
  kind: "speech" | "transcription" | "video";
  rates: {
    rate: keyof AudioPricing | "video_second";
    /** What the rate is for where a model has several: a video's resolution. */
    variant: string | null;
    usd: number;
    sar: number;
  }[];
}

/** A speech or transcription model's rates, each in its own unit, in SAR and USD. */
const audioRates = (usd: AudioPricing, sar: AudioPricing) =>
  (Object.keys(usd) as (keyof AudioPricing)[]).map(
    (rate): MediaFigures["rates"][number] => ({
      rate,
      variant: null,
      usd: Number(usd[rate]) * AUDIO_RATE_SCALE[rate],
      sar: Number(sar[rate]) * AUDIO_RATE_SCALE[rate],
    }),
  );

const perMillion = (perToken: string | undefined) =>
  perToken === undefined ? null : Number(perToken) * 1_000_000;

const addCounts = (into: number[], from: readonly number[]) => {
  for (let i = 0; i < from.length; i++) {
    into[i] = (into[i] ?? 0) + (from[i] ?? 0);
  }
};

/**
 * The speech, transcription and video models on offer (C8), which the general list leaves out:
 * each with its kind, its own rates and, for a video model, the durations and sizes it is made in.
 */
export const listMediaModels = async (
  gateway?: GatewayClient,
  now?: number,
) => {
  const [audio, videos] = await Promise.all([
    listAudioModels(gateway, now),
    listVideoModels(gateway, now),
  ]);
  return [
    ...audio.speech.map((model) => ({
      model,
      kind: "speech" as const,
      rates: audioRates(model.pricing, model.pricing_sar),
    })),
    ...audio.transcription.map((model) => ({
      model,
      kind: "transcription" as const,
      rates: audioRates(model.pricing, model.pricing_sar),
    })),
    ...videos.map((model) => ({
      model: { ...model, description: model.description ?? "", created: null },
      kind: "video" as const,
      // a second of video at each resolution on offer (pricing_skus: duration_seconds_720p)
      rates: Object.entries(model.pricing_skus).map(
        ([sku, usd]): MediaFigures["rates"][number] => ({
          rate: "video_second",
          variant: sku.replace(/^duration_seconds_?/, "") || null,
          usd: Number(usd),
          sar: Number(model.pricing_skus_sar[sku]),
        }),
      ),
    })),
  ].map(({ model, kind, rates }) => ({
    id: model.id,
    name: model.name,
    description: model.description,
    created: model.created,
    usdToSarRate: model.usd_to_sar_rate,
    inputModalities: [kind === "transcription" ? "audio" : "text"],
    outputModalities: [
      kind === "speech" ? "audio" : kind === "video" ? "video" : "text",
    ],
    media: { kind, rates } as MediaFigures,
    durations: "supported_durations" in model ? model.supported_durations : [],
    sizes: "supported_sizes" in model ? model.supported_sizes : [],
  }));
};

/** Every offered model, as the catalog list shows it. `gateway` and `now` are for tests. */
export const listCatalog = async ({
  gateway,
  now = new Date(),
}: { gateway?: GatewayClient; now?: Date } = {}) => {
  const [{ models, keysById }, mediaModels] = await Promise.all([
    listOfferedWithKeys(gateway, now.getTime()),
    listMediaModels(gateway, now.getTime()),
  ]);
  const ids = models.map((model) => model.id);
  const [records, endpoints, terms, [settings], [state]] = await Promise.all([
    ids.length
      ? db
          .select({ id: catalogModel.id, releasedOn: catalogModel.releasedOn })
          .from(catalogModel)
          .where(inArray(catalogModel.id, ids))
      : [],
    ids.length
      ? db
          .select({
            modelId: catalogModelEndpoint.modelId,
            provider: catalogModelEndpoint.provider,
            providerModel: catalogModelEndpoint.providerModel,
          })
          .from(catalogModelEndpoint)
          .where(inArray(catalogModelEndpoint.modelId, ids))
      : [],
    db
      .select({
        keyId: providerEndpoint.keyId,
        region: providerEndpoint.region,
        retentionDays: providerEndpoint.retentionDays,
        trainsOnData: providerEndpoint.trainsOnData,
      })
      .from(providerEndpoint),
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
  const minCalls = settings?.minCalls ?? 20;
  const isTrafficPublic = settings?.isTrafficPublic ?? false;
  const latencyBounds = state?.latencyBounds ?? [];
  const throughputBounds = state?.throughputBounds ?? [];

  // which catalog model each (provider, provider's model) serves
  const modelOf = new Map(
    endpoints.map((e) => [
      JSON.stringify([e.provider, e.providerModel]),
      e.modelId,
    ]),
  );
  const since = new Date(
    now.getTime() - Math.max(SUMMARY_DAYS, VOLUME_DAYS) * DAY_MS,
  );
  const stats = endpoints.length
    ? await db
        .select({
          hour: modelEndpointStatHourly.hour,
          provider: modelEndpointStatHourly.provider,
          model: modelEndpointStatHourly.model,
          succeeded: modelEndpointStatHourly.succeeded,
          promptTokens: modelEndpointStatHourly.promptTokens,
          completionTokens: modelEndpointStatHourly.completionTokens,
          timeToFirstTokenMs: modelEndpointStatHourly.timeToFirstTokenMs,
          throughput: modelEndpointStatHourly.throughput,
        })
        .from(modelEndpointStatHourly)
        .where(
          and(
            gte(modelEndpointStatHourly.hour, since),
            inArray(modelEndpointStatHourly.provider, [
              ...new Set(endpoints.map((e) => e.provider)),
            ]),
          ),
        )
    : [];
  const summaryFrom = now.getTime() - SUMMARY_DAYS * DAY_MS;
  const figures = new Map<
    string,
    { succeeded: number; ttft: number[]; throughput: number[]; tokens: number }
  >();
  for (const row of stats) {
    const id = modelOf.get(JSON.stringify([row.provider, row.model]));
    if (!id) continue;
    const f = figures.get(id) ?? {
      succeeded: 0,
      ttft: [],
      throughput: [],
      tokens: 0,
    };
    f.tokens += row.promptTokens + row.completionTokens;
    if (row.hour.getTime() >= summaryFrom) {
      f.succeeded += row.succeeded;
      addCounts(f.ttft, row.timeToFirstTokenMs);
      addCounts(f.throughput, row.throughput);
    }
    figures.set(id, f);
  }

  const releasedOf = new Map(records.map((r) => [r.id, r.releasedOn]));
  const termsOf = new Map(terms.map((t) => [t.keyId, t]));
  const providersOf = new Map<string, string[]>();
  for (const e of endpoints) {
    providersOf.set(e.modelId, [
      ...new Set([...(providersOf.get(e.modelId) ?? []), e.provider]),
    ]);
  }

  return {
    // every tab shows, as OpenRouter's, one with no model yet at a count of 0
    outputs: CATALOG_LIST_TABS.map((output) => ({ output, isEnabled: true })),
    isTrafficPublic,
    models: [
      ...models.map((model) => {
        const f = figures.get(model.id);
        const enough = (f?.succeeded ?? 0) >= minCalls;
        return {
          id: model.id,
          name: model.name,
          description: model.description,
          author: model.id.slice(0, model.id.indexOf("/")),
          providers: providersOf.get(model.id) ?? [],
          inputModalities: model.architecture.input_modalities,
          outputModalities: model.architecture.output_modalities,
          contextLength: model.context_length,
          /** Unix seconds, as the public catalog's `created`. */
          created: model.created,
          releasedOn: releasedOf.get(model.id) ?? null,
          pricing: {
            inputSar: perMillion(model.pricing_sar.prompt),
            outputSar: perMillion(model.pricing_sar.completion),
            cacheReadSar: perMillion(model.pricing_sar.input_cache_read),
            inputUsd: perMillion(model.pricing.prompt),
            outputUsd: perMillion(model.pricing.completion),
            cacheReadUsd: perMillion(model.pricing.input_cache_read),
          },
          latencyMs: enough && f ? quantile(f.ttft, latencyBounds, 0.5) : null,
          throughput:
            enough && f ? quantile(f.throughput, throughputBounds, 0.5) : null,
          weeklyTokens: isTrafficPublic ? (f?.tokens ?? 0) : null,
          /** Offered free (SPEC C3, CAT-14). */
          isFree: model.is_free,
          media: null as MediaFigures | null,
          // the data terms of the keys that serve it (ADR 0015), never the keys themselves
          endpoints: (keysById.get(model.id) ?? []).flatMap((keyId) => {
            const t = termsOf.get(keyId);
            return t
              ? [
                  {
                    region: t.region,
                    retentionDays: t.retentionDays,
                    trainsOnData: t.trainsOnData,
                  },
                ]
              : [];
          }),
        };
      }),
      // the speech, transcription and video models, each under its own tab, with its own rates
      ...mediaModels.map((model) => {
        const author = model.id.slice(0, model.id.indexOf("/"));
        return {
          id: model.id,
          name: model.name,
          description: model.description,
          author,
          providers: [author],
          inputModalities: model.inputModalities,
          outputModalities: model.outputModalities,
          contextLength: null,
          created: model.created,
          releasedOn: null,
          pricing: {
            inputSar: null,
            outputSar: null,
            cacheReadSar: null,
            inputUsd: null,
            outputUsd: null,
            cacheReadUsd: null,
          },
          latencyMs: null,
          throughput: null,
          weeklyTokens: null,
          isFree: false,
          media: model.media as MediaFigures | null,
          endpoints: [],
        };
      }),
    ],
  };
};

export type CatalogList = Awaited<ReturnType<typeof listCatalog>>;

/** The models a user pinned (SPEC CAT-06). */
export const listPins = async (userId: string) =>
  (
    await db
      .select({ modelId: catalogPin.modelId })
      .from(catalogPin)
      .where(eq(catalogPin.userId, userId))
  ).map((pin) => pin.modelId);

export const pinModel = (userId: string, modelId: string) =>
  db.insert(catalogPin).values({ userId, modelId }).onConflictDoNothing();

export const unpinModel = (userId: string, modelId: string) =>
  db
    .delete(catalogPin)
    .where(and(eq(catalogPin.userId, userId), eq(catalogPin.modelId, modelId)));
