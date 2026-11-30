import { and, gte, inArray } from "@workspace/db";
import {
  catalogSettings,
  modelEndpointStatHourly,
  providerEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  blankProviderProfile,
  providerLogoUrl,
  readProviderProfiles,
} from "../providers";
import { listOfferedWithKeys } from "../v1/models";

import type { OfferedEndpoint } from "../v1/models";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The providers as the catalog shows them (SPEC C10,
 * docs/platform/plans/providers.md): staff's profile of each provider, its
 * logo, and the public list and page, built from the models on offer so a
 * hidden or draft model never shows.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The provider page's chart and its monthly figure. */
export const PROVIDER_PAGE_DAYS = 30;

const perMillion = (perToken: string | undefined) =>
  perToken === undefined ? null : Number(perToken) * 1_000_000;

/**
 * The data terms of a provider's live keys, worst case first (ADR 0015): it
 * trains if one key may, and keeps prompts as long as the longest; a key with
 * no recorded terms is unknown, and unknown is the worst case.
 */
const termsOf = (
  keyIds: string[],
  byKey: Map<
    string,
    {
      region: string;
      retentionDays: number | null;
      trainsOnData: boolean | null;
    }
  >,
) => {
  const rows = keyIds.map((keyId) => byKey.get(keyId));
  const isKnown = rows.length > 0 && rows.every((row) => row !== undefined);
  const known = rows.filter((row) => row !== undefined);
  const trainsOnData =
    !isKnown || known.some((row) => row.trainsOnData === null)
      ? null
      : known.some((row) => row.trainsOnData);
  const retentionDays =
    !isKnown || known.some((row) => row.retentionDays === null)
      ? null
      : Math.max(...known.map((row) => row.retentionDays ?? 0));
  return {
    trainsOnData,
    retentionDays,
    regions: [...new Set(known.map((row) => row.region))].sort(),
  };
};

/** The offered models grouped by the provider that serves them. */
const offeredByProvider = (endpointsById: Map<string, OfferedEndpoint[]>) => {
  const byProvider = new Map<string, OfferedEndpoint[]>();
  for (const endpoints of endpointsById.values()) {
    for (const endpoint of endpoints) {
      byProvider.set(endpoint.provider, [
        ...(byProvider.get(endpoint.provider) ?? []),
        endpoint,
      ]);
    }
  }
  return byProvider;
};

const readCommon = async (gateway: GatewayClient | undefined, now: Date) => {
  const { endpointsById } = await listOfferedWithKeys(gateway, now.getTime());
  const byProvider = offeredByProvider(endpointsById);
  const ids = [...byProvider.keys()];
  const [profiles, terms, [settings]] = await Promise.all([
    readProviderProfiles(ids),
    db
      .select({
        keyId: providerEndpoint.keyId,
        region: providerEndpoint.region,
        retentionDays: providerEndpoint.retentionDays,
        trainsOnData: providerEndpoint.trainsOnData,
      })
      .from(providerEndpoint),
    db
      .select({ isTrafficPublic: catalogSettings.isTrafficPublic })
      .from(catalogSettings),
  ]);
  return {
    byProvider,
    profileOf: new Map(profiles.map((row) => [row.id, row])),
    termsByKey: new Map(terms.map((row) => [row.keyId, row])),
    isTrafficPublic: settings?.isTrafficPublic ?? false,
  };
};

/** The tokens each provider's offered models processed, by UTC day, over the page's window. */
const tokensByDay = async (
  byProvider: Map<string, OfferedEndpoint[]>,
  now: Date,
) => {
  const providers = [...byProvider.keys()];
  if (!providers.length) return new Map<string, Map<number, number>>();
  const since = new Date(
    Math.floor(now.getTime() / DAY_MS) * DAY_MS -
      (PROVIDER_PAGE_DAYS - 1) * DAY_MS,
  );
  const rows = await db
    .select({
      hour: modelEndpointStatHourly.hour,
      provider: modelEndpointStatHourly.provider,
      model: modelEndpointStatHourly.model,
      promptTokens: modelEndpointStatHourly.promptTokens,
      completionTokens: modelEndpointStatHourly.completionTokens,
    })
    .from(modelEndpointStatHourly)
    .where(
      and(
        gte(modelEndpointStatHourly.hour, since),
        inArray(modelEndpointStatHourly.provider, providers),
      ),
    );
  // only the models it offers today count
  const offered = new Set(
    [...byProvider].flatMap(([provider, endpoints]) =>
      endpoints.map((e) => `${provider}\u0000${e.providerModel.toLowerCase()}`),
    ),
  );
  const out = new Map<string, Map<number, number>>();
  for (const row of rows) {
    if (!offered.has(`${row.provider}\u0000${row.model.toLowerCase()}`))
      continue;
    const day = Math.floor(row.hour.getTime() / DAY_MS) * DAY_MS;
    const days = out.get(row.provider) ?? new Map<number, number>();
    days.set(
      day,
      (days.get(day) ?? 0) + row.promptTokens + row.completionTokens,
    );
    out.set(row.provider, days);
  }
  return out;
};

const summaryOf = (
  id: string,
  endpoints: OfferedEndpoint[],
  common: Awaited<ReturnType<typeof readCommon>>,
  days: Map<number, number> | undefined,
  now: Date,
) => {
  const profile = common.profileOf.get(id) ?? blankProviderProfile(id);
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const sum = (from: number) =>
    [...(days ?? new Map<number, number>())]
      .filter(([day]) => day >= from)
      .reduce((total, [, tokens]) => total + tokens, 0);
  return {
    id,
    name: profile.displayName,
    description: profile.description,
    headquarters: profile.headquarters,
    termsUrl: profile.termsUrl,
    privacyUrl: profile.privacyUrl,
    logoUrl: providerLogoUrl(id, profile.logoHash),
    modelCount: new Set(endpoints.map((e) => e.model.id)).size,
    freeCount: new Set(
      endpoints.filter((e) => e.model.is_free).map((e) => e.model.id),
    ).size,
    inputModalities: [
      ...new Set(
        endpoints.flatMap((e) => e.model.architecture.input_modalities),
      ),
    ].sort(),
    outputModalities: [
      ...new Set(
        endpoints.flatMap((e) => e.model.architecture.output_modalities),
      ),
    ].sort(),
    ...termsOf(
      [...new Set(endpoints.flatMap((e) => e.keyIds))],
      common.termsByKey,
    ),
    // tokens only when staff make traffic public (CAT-11), as the catalog list
    dailyTokens: common.isTrafficPublic ? sum(today) : null,
    monthlyTokens: common.isTrafficPublic ? sum(0) : null,
  };
};

/** Every provider with at least one model on offer, busiest first, then by name. */
export const listProviders = async ({
  gateway,
  now = new Date(),
}: { gateway?: GatewayClient; now?: Date } = {}) => {
  const common = await readCommon(gateway, now);
  const tokens = common.isTrafficPublic
    ? await tokensByDay(common.byProvider, now)
    : new Map<string, Map<number, number>>();
  const providers = [...common.byProvider]
    .map(([id, endpoints]) =>
      summaryOf(id, endpoints, common, tokens.get(id), now),
    )
    .sort(
      (a, b) =>
        (b.monthlyTokens ?? 0) - (a.monthlyTokens ?? 0) ||
        a.name.localeCompare(b.name),
    );
  return { isTrafficPublic: common.isTrafficPublic, providers };
};

/** A provider's page: its summary, its models at its own prices, and its tokens by day. */
export const getProviderPage = async (
  id: string,
  { gateway, now = new Date() }: { gateway?: GatewayClient; now?: Date } = {},
) => {
  const common = await readCommon(gateway, now);
  const endpoints = common.byProvider.get(id);
  if (!endpoints) {
    return undefined;
  }
  const tokens = common.isTrafficPublic
    ? (await tokensByDay(new Map([[id, endpoints]]), now)).get(id)
    : undefined;
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return {
    ...summaryOf(id, endpoints, common, tokens, now),
    chart: common.isTrafficPublic
      ? Array.from({ length: PROVIDER_PAGE_DAYS }, (_, i) => {
          const day = today - (PROVIDER_PAGE_DAYS - 1 - i) * DAY_MS;
          return {
            day: new Date(day).toISOString().slice(0, 10),
            tokens: tokens?.get(day) ?? 0,
          };
        })
      : null,
    models: endpoints
      .map(({ model }) => ({
        id: model.id,
        name: model.name,
        description: model.description,
        author: model.id.slice(0, model.id.indexOf("/")),
        created: model.created,
        contextLength: model.context_length,
        isFree: model.is_free,
        pricing: {
          inputSar: perMillion(model.pricing_sar.prompt),
          outputSar: perMillion(model.pricing_sar.completion),
          cacheReadSar: perMillion(model.pricing_sar.input_cache_read),
          inputUsd: perMillion(model.pricing.prompt),
          outputUsd: perMillion(model.pricing.completion),
        },
      }))
      .sort(
        (a, b) =>
          (b.created ?? -1) - (a.created ?? -1) || a.id.localeCompare(b.id),
      ),
  };
};

export type ProviderList = Awaited<ReturnType<typeof listProviders>>;
export type ProviderPage = NonNullable<
  Awaited<ReturnType<typeof getProviderPage>>
>;
