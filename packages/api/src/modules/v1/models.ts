import { getGateway } from "@workspace/gateway-client/server";
import { formatRateE6 } from "@workspace/shared/utils";

import { getPublishedByPair } from "../catalog/models";
import { getCatalogSettings } from "../catalog/settings";
import { currentProviderPrices } from "../model-prices/catalog";
import { usdToSar } from "../model-prices/rates";
import { getPricingSettings } from "../pricing/pricing";

import type { getPublishedByPair as PublishedLookup } from "../catalog/models";
import type { ModelPriceVersion } from "../model-prices/prices";
import type {
  GatewayClient,
  GatewayModel,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

/**
 * GET /api/v1/models: the models the gateway can serve, in OpenRouter's
 * shape, at our provider-wide price in force (ADMIN-09, ADR 0018), which the
 * gateway charges through its pricing overrides, with no markup (ADR 0010:
 * the platform's revenue is the top-up fee), so the price shown is the price
 * charged. `pricing` is USD per token, as OpenRouter's; `pricing_sar` is the
 * same in SAR at the current effective USD to SAR rate (ADR 0017), which is
 * what new requests convert at. A model the gateway lists without a price of
 * ours is not offered. Newest first, by the creation time the provider reports.
 */

export interface PublicPricing {
  prompt: string;
  completion: string;
  input_cache_read?: string;
  input_cache_write?: string;
  /** An input image, as OpenRouter's `image`. */
  image?: string;
  /** An output image at the model's flat rate, as OpenRouter's `image_output` (C8). */
  image_output?: string;
  /** An output image token, as OpenRouter's `image_token`: what models priced by tokens charge. */
  image_token?: string;
}

/** The image rates shown, by the gateway's name for each (C8). */
const IMAGE_RATES = {
  image: "input_cost_per_image",
  image_output: "output_cost_per_image",
  image_token: "output_cost_per_image_token",
} as const;

/**
 * What one output token costs: the text rate, or for an image model priced by tokens the output
 * image token rate, since the tokens its answers report are image tokens (C8). Null when neither.
 */
export const outputUsdOf = (price: ModelPriceVersion) =>
  price.outputUsd ?? price.otherRates[IMAGE_RATES.image_token] ?? null;

/**
 * Whether a model transcribes: audio in, text alone out, and either priced by the second of audio
 * heard or, for one priced by tokens (Gemini's), given staff's transcription figures, which a chat
 * model that hears audio never has.
 */
export const isTranscription = (
  record: PublishedModel,
  price: ModelPriceVersion,
) =>
  record.inputModalities.includes("audio") &&
  record.outputModalities.length === 1 &&
  record.outputModalities[0] === "text" &&
  (price.otherRates.input_cost_per_second !== undefined ||
    record.transcriptionAudioTokensPerMinute !== null);

/** Whether a model only makes speech: audio out and no text. */
export const isSpeechOnly = (record: PublishedModel) =>
  record.outputModalities.includes("audio") &&
  !record.outputModalities.includes("text");

/**
 * Whether a model that makes images (and no text) is priced by the tokens its answers report: its
 * image token rate, or its text output rate where it has none, as the engine prices an image
 * (plugins/credits/images.go reads the same).
 */
const isImageTokenPriced = (record: PublishedModel, price: ModelPriceVersion) =>
  record.outputModalities.includes("image") &&
  !record.outputModalities.includes("text") &&
  (Number(price.otherRates[IMAGE_RATES.image_token] ?? 0) > 0 ||
    Number(price.outputUsd ?? 0) > 0);

/** An image model is priced when any output image rate is set: per image, size, quality, pixel or token. */
const imageOutputRates = (price: ModelPriceVersion) =>
  Object.entries(price.otherRates).filter(
    ([name]) =>
      name.startsWith("output_cost_per_image") ||
      name === "output_cost_per_pixel",
  );

export interface PublicModel {
  id: string;
  name: string;
  /** What staff wrote about the model; empty until they do. */
  description: string;
  /** Unix seconds: when the provider says it created the model, as OpenRouter's `created`. */
  created: number | null;
  context_length: number | null;
  architecture: {
    modality: string | null;
    input_modalities: string[];
    output_modalities: string[];
    tokenizer: string | null;
  };
  pricing: PublicPricing;
  /** The same prices in SAR per token, at `usd_to_sar_rate`. */
  pricing_sar: PublicPricing;
  /** The effective USD to SAR rate the SAR prices use, as a decimal string. */
  usd_to_sar_rate: string;
  top_provider: {
    context_length: number | null;
    max_completion_tokens: number | null;
  };
  /**
   * Offered free (SPEC C3, CAT-14): staff marked it free and its price is 0.
   * A free request counts against the account's daily free requests.
   */
  is_free: boolean;
  /**
   * The date after which the model may be removed, as OpenRouter's
   * (YYYY-MM-DD), or null. A notice: staff retire a model by hand (CAT-15).
   */
  expiration_date: string | null;
  /** The model to move to before then, when staff named one (ours, not OpenRouter's). */
  replacement_model: string | null;
}

export type PublishedModel = NonNullable<
  ReturnType<Awaited<ReturnType<typeof PublishedLookup>>["get"]>
>;

export const CACHE_MS = 60_000;
let cached: { at: number; catalog: OfferedCatalog } | undefined;

/**
 * The models on offer. With an `access` that names provider keys (an
 * organization with a data policy, ADR 0015), only the models those keys
 * serve: a model is listed when the gateway says one of them serves it, so a
 * policy nothing satisfies lists nothing. Only the full catalog is cached.
 */
export const listPublicModels = async (
  gateway: GatewayClient = getGateway(),
  now = Date.now(),
  access: VirtualKeyAccess = { allowAll: true },
): Promise<{ data: PublicModel[] }> => {
  const { models } = await listOffered(gateway, now, access);
  return { data: models };
};

/**
 * The full catalog with, for each model, the provider keys that serve it
 * (`accessible_by_keys`): for our own pages, which read those keys' data
 * terms (catalog filters, SPEC CAT-02). The keys are never in the public API.
 */
export const listOfferedWithKeys = (
  gateway: GatewayClient = getGateway(),
  now = Date.now(),
) => listOffered(gateway, now, { allowAll: true });

const listOffered = async (
  gateway: GatewayClient,
  now: number,
  access: VirtualKeyAccess,
): Promise<OfferedCatalog> => {
  if (access.allowAll && cached && now - cached.at < CACHE_MS) {
    return cached.catalog;
  }
  const allowedKeys = access.allowAll
    ? undefined
    : new Set(access.providers.flatMap((provider) => provider.keyIds));
  if (allowedKeys?.size === 0) {
    return { models: [], keysById: new Map(), endpointsById: new Map() };
  }
  // the gateway says which keys serve each model only when asked about named keys
  // (`accessible_by_keys`); with no restriction, every key it holds is named, so our own pages
  // (data terms per endpoint, model access) can tell. A provider with no key keeps all its models.
  const askedKeys = allowedKeys
    ? [...allowedKeys]
    : (await gateway.listProviderKeys()).map((key) => key.id);
  const [listed, settings, prices, published, catalogSettings] =
    await Promise.all([
      gateway.listModels(askedKeys),
      getPricingSettings(),
      currentProviderPrices(),
      getPublishedByPair(),
      getCatalogSettings(),
    ]);
  // what the credits plugin serves (plugins/credits/free.go): a price of 0 only when staff
  // marked the model free, and free models only while they are switched on
  const offeredAtThisPrice = (
    record: PublishedModel | undefined,
    price: ModelPriceVersion | undefined,
  ) =>
    !!record &&
    !!price &&
    // a speech model (audio out, no text) is not a model of this list: OpenRouter lists them
    // apart (/api/v1/audio/speech/models), and their prices are per character or per second
    !isSpeechOnly(record) &&
    // nor a transcription model (audio in, text out, priced by the second of audio), which
    // OpenRouter serves apart too, at /api/v1/audio/transcriptions
    !isTranscription(record, price) &&
    // nor a model offered for video (staff set its durations and sizes): it takes video requests
    // only (plugins/credits), and is listed at /api/v1/videos/models
    !record.videoDurations?.length &&
    hasPrice(price) &&
    // an image model priced by tokens is served only once staff set the most tokens of one image
    // (plugins/credits/images.go)
    !(
      isImageTokenPriced(record, price) && record.imageOutputTokensMax === null
    ) &&
    (!isZeroPrice(price) ||
      (record.isFree && catalogSettings.isFreeModelsEnabled));
  const models = allowedKeys
    ? listed.filter((model) =>
        model.accessible_by_keys?.some((keyId) => allowedKeys.has(keyId)),
      )
    : listed;
  // each offered model's endpoints (SPEC C10: one model may be served by several providers),
  // with the keys that serve them, for our own pages only
  const endpointsById = new Map<string, OfferedEndpoint[]>();
  for (const model of models) {
    const price = prices.get(model.provider, model.name);
    // only what staff published (docs/platform/plans/catalog-foundation.md): the gateway
    // refuses the rest
    const record = published.get(model.provider, model.name);
    if (
      model.is_deprecated ||
      !record ||
      !price ||
      !offeredAtThisPrice(record, price)
    ) {
      continue;
    }
    endpointsById.set(record.id, [
      ...(endpointsById.get(record.id) ?? []),
      {
        provider: model.provider,
        providerModel: model.name,
        model: toPublicModel(
          model,
          record,
          price,
          settings.effectiveUsdToSarRateE6,
        ),
        keyIds: model.accessible_by_keys ?? [],
      },
    ]);
  }
  // one public model per catalog id: the endpoint its id names (a request for `openai/gpt-4o`
  // goes to openai until routing between providers, C5), else the first
  const keysById = new Map<string, string[]>();
  const publicModels = [...endpointsById]
    .map(([id, endpoints]) => {
      keysById.set(id, [...new Set(endpoints.flatMap((e) => e.keyIds))]);
      const named = endpoints.find((e) => id.startsWith(`${e.provider}/`));
      return (named ?? endpoints[0]!).model;
    })
    .sort(newestFirst);

  const catalog = { models: publicModels, keysById, endpointsById };
  if (access.allowAll) {
    cached = { at: now, catalog };
  }
  return catalog;
};

/** One way an offered model is served: a provider's model, at that provider's price. */
export interface OfferedEndpoint {
  provider: string;
  providerModel: string;
  /** The model as this endpoint offers it (its price, context and limits). */
  model: PublicModel;
  keyIds: string[];
}

interface OfferedCatalog {
  models: PublicModel[];
  /** The keys that serve each offered model, by its catalog id. */
  keysById: Map<string, string[]>;
  endpointsById: Map<string, OfferedEndpoint[]>;
}

/** For tests: forget the cached catalog. */
export const clearModelCache = () => {
  cached = undefined;
};

// newest first, as people look for the latest models; a model whose provider
// gave no creation time comes after those with one; ties by id
const newestFirst = (a: PublicModel, b: PublicModel) =>
  (b.created ?? -1) - (a.created ?? -1) || a.id.localeCompare(b.id);

// a model without prompt and completion prices, or an image model without an output image price,
// is not offered: the credits plugin refuses what it cannot price
const hasPrice = (price: ModelPriceVersion) =>
  (price.inputUsd !== null && price.outputUsd !== null) ||
  imageOutputRates(price).length > 0;

// nothing to pay: prompt, completion, cache read and every output image rate all 0
const isZeroPrice = (price: ModelPriceVersion) =>
  Number(price.inputUsd) === 0 &&
  Number(price.outputUsd) === 0 &&
  (price.cacheReadUsd === null || Number(price.cacheReadUsd) === 0) &&
  imageOutputRates(price).every(([, rate]) => Number(rate) === 0);

const toPublicModel = (
  model: GatewayModel,
  record: PublishedModel,
  price: ModelPriceVersion,
  usdToSarRateE6: number,
): PublicModel => {
  const pricing = (toPrice: (usd: string) => string): PublicPricing => ({
    prompt: price.inputUsd === null ? "0" : toPrice(price.inputUsd),
    completion: toPrice(outputUsdOf(price) ?? "0"),
    ...(price.cacheReadUsd === null
      ? {}
      : { input_cache_read: toPrice(price.cacheReadUsd) }),
    ...(price.cacheWriteUsd === null
      ? {}
      : { input_cache_write: toPrice(price.cacheWriteUsd) }),
    ...Object.fromEntries(
      Object.entries(IMAGE_RATES).flatMap(([field, rate]) => {
        const usd = price.otherRates[rate];
        return usd === undefined ? [] : [[field, toPrice(usd)]];
      }),
    ),
  });
  const contextLength = model.context_length ?? model.max_input_tokens ?? null;

  return {
    id: record.id,
    name: record.name,
    description: record.description,
    // the day the maker released it, which staff set; else when the provider says it created it
    created:
      record.releasedOn === null
        ? (model.created ?? null)
        : Date.parse(`${record.releasedOn}T00:00:00Z`) / 1000,
    context_length: contextLength,
    architecture: {
      modality: `${record.inputModalities.join("+")}->${record.outputModalities.join("+")}`,
      input_modalities: record.inputModalities,
      output_modalities: record.outputModalities,
      tokenizer: model.architecture?.tokenizer ?? null,
    },
    pricing: pricing((usd) => usd),
    pricing_sar: pricing((usd) => usdToSar(usd, usdToSarRateE6)),
    usd_to_sar_rate: formatRateE6(usdToSarRateE6),
    top_provider: {
      context_length: contextLength,
      max_completion_tokens: model.max_output_tokens ?? null,
    },
    is_free: record.isFree && isZeroPrice(price),
    expiration_date: record.retiresOn,
    replacement_model: record.replacementModelId,
  };
};
