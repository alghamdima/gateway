import { createHash } from "node:crypto";

import { and, desc, eq, gte, inArray } from "@workspace/db";
import {
  MAX_CATALOG_PROVIDER_LOGO_BYTES,
  catalogProvider,
  catalogProviderChange,
  catalogProviderLogo,
  catalogSettings,
  modelEndpointStatHourly,
  providerEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { listOfferedWithKeys } from "../v1/models";
import { logoTypeOf } from "./logo";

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

export interface ProviderProfileFields {
  displayName: string;
  description: string;
  headquarters: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  acceptsByok: boolean;
}

const profileColumns = {
  id: catalogProvider.id,
  displayName: catalogProvider.displayName,
  description: catalogProvider.description,
  headquarters: catalogProvider.headquarters,
  termsUrl: catalogProvider.termsUrl,
  privacyUrl: catalogProvider.privacyUrl,
  acceptsByok: catalogProvider.acceptsByok,
  logoHash: catalogProvider.logoHash,
};

type ProfileRow = Awaited<ReturnType<typeof readProfiles>>[number];

const readProfiles = (ids?: string[]) =>
  ids
    ? ids.length
      ? db
          .select(profileColumns)
          .from(catalogProvider)
          .where(inArray(catalogProvider.id, ids))
      : Promise.resolve([])
    : db.select(profileColumns).from(catalogProvider);

/** A provider with no profile yet: its gateway name, nothing else known. */
const blankProfile = (id: string): ProfileRow => ({
  id,
  displayName: id,
  description: "",
  headquarters: null,
  termsUrl: null,
  privacyUrl: null,
  acceptsByok: false,
  logoHash: null,
});

/** Where a provider's logo is served; the hash makes a new logo a new URL. */
export const providerLogoUrl = (id: string, hash: string | null) =>
  hash
    ? `/api/catalog/providers/${encodeURIComponent(id)}/logo?v=${hash.slice(0, 16)}`
    : null;

const recordOf = (row: ProfileRow) => ({
  displayName: row.displayName,
  description: row.description,
  headquarters: row.headquarters,
  termsUrl: row.termsUrl,
  privacyUrl: row.privacyUrl,
  acceptsByok: row.acceptsByok,
  logoHash: row.logoHash,
});

// ---- staff ------------------------------------------------------------------

/** Every provider profile staff saved, for the admin's list. */
export const listProviderProfiles = async () =>
  (await readProfiles()).map((row) => ({
    ...row,
    logoUrl: providerLogoUrl(row.id, row.logoHash),
  }));

/** A provider's profile and its history, for its admin page. */
export const getProviderProfile = async (id: string) => {
  const [[row], changes] = await Promise.all([
    readProfiles([id]),
    db
      .select({
        before: catalogProviderChange.before,
        after: catalogProviderChange.after,
        changedBy: catalogProviderChange.changedBy,
        changedAt: catalogProviderChange.changedAt,
      })
      .from(catalogProviderChange)
      .where(eq(catalogProviderChange.providerId, id))
      .orderBy(
        desc(catalogProviderChange.changedAt),
        desc(catalogProviderChange.id),
      ),
  ]);
  const profile = row ?? blankProfile(id);
  return {
    ...profile,
    hasProfile: !!row,
    logoUrl: providerLogoUrl(id, profile.logoHash),
    changes,
  };
};

/**
 * Changes a provider's profile, made on staff's first save, recording before
 * and after. Rows are locked so two staff saving at once are recorded in order.
 */
const changeProfile = (
  id: string,
  staffId: string,
  change: (current: ProfileRow, tx: Tx) => Promise<Partial<ProfileRow>>,
) =>
  db.transaction(async (tx) => {
    const [existing] = await tx
      .select(profileColumns)
      .from(catalogProvider)
      .where(eq(catalogProvider.id, id))
      .for("update");
    const current = existing ?? blankProfile(id);
    const next = { ...current, ...(await change(current, tx)) };
    const values = {
      ...recordOf(next),
      updatedAt: new Date(),
      updatedBy: staffId,
    };
    const [saved] = await tx
      .insert(catalogProvider)
      .values({ id, ...values })
      .onConflictDoUpdate({ target: catalogProvider.id, set: values })
      .returning(profileColumns);
    const before = existing ? recordOf(existing) : null;
    const after = recordOf(saved!);
    await tx.insert(catalogProviderChange).values({
      providerId: id,
      before,
      after,
      changedBy: staffId,
    });
    return { before, after };
  });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const saveProviderProfile = ({
  id,
  staffId,
  ...fields
}: ProviderProfileFields & { id: string; staffId: string }) =>
  changeProfile(id, staffId, async () => fields);

const logoError = (code: string) =>
  new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: `admin:providers.profile.error.${code}`,
  });

/** Replaces a provider's logo (sent base64-encoded); its hash, not its bytes, goes in the history. */
export const setProviderLogo = async ({
  id,
  staffId,
  data,
}: {
  id: string;
  staffId: string;
  data: string;
}) => {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_CATALOG_PROVIDER_LOGO_BYTES) {
    throw logoError("logoSize");
  }
  const contentType = logoTypeOf(bytes);
  if (!contentType) {
    throw logoError("logoType");
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  return changeProfile(id, staffId, async (_current, tx) => {
    // the profile row must exist before its logo: the logo's key refers to it
    await tx
      .insert(catalogProvider)
      .values({ id, displayName: id, updatedBy: staffId })
      .onConflictDoNothing();
    await tx
      .insert(catalogProviderLogo)
      .values({ providerId: id, contentType, bytes, hash })
      .onConflictDoUpdate({
        target: catalogProviderLogo.providerId,
        set: { contentType, bytes, hash, updatedAt: new Date() },
      });
    return { logoHash: hash };
  });
};

export const removeProviderLogo = ({
  id,
  staffId,
}: {
  id: string;
  staffId: string;
}) =>
  changeProfile(id, staffId, async (_current, tx) => {
    await tx
      .delete(catalogProviderLogo)
      .where(eq(catalogProviderLogo.providerId, id));
    return { logoHash: null };
  });

// ---- public -----------------------------------------------------------------

/** A provider's logo, for the public route. */
export const getProviderLogo = async (id: string) => {
  const [logo] = await db
    .select({
      contentType: catalogProviderLogo.contentType,
      bytes: catalogProviderLogo.bytes,
      hash: catalogProviderLogo.hash,
    })
    .from(catalogProviderLogo)
    .where(eq(catalogProviderLogo.providerId, id));
  return logo;
};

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
    readProfiles(ids),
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
  const profile = common.profileOf.get(id) ?? blankProfile(id);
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
