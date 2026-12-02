import { catalogProvider } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { formatRateE6 } from "@workspace/shared/utils";

import { getPublishedByPair } from "../catalog/models";
import { currentProviderPrices } from "../model-prices/catalog";
import { usdToSar } from "../model-prices/rates";
import { getPricingSettings } from "../pricing/pricing";
import { CACHE_MS, isSpeechOnly, isTranscription } from "./models";

import type { ModelPriceVersion } from "../model-prices/prices";
import type { PublishedModel } from "./models";
import type {
  GatewayClient,
  GatewayModel,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

/**
 * The speech and transcription models on offer (C8), as OpenRouter serves them apart from its
 * general list: GET /api/v1/audio/speech/models in OpenRouter's speech shape, and
 * GET /api/v1/models?output_modalities=transcription (or speech) in the general shape. A model is
 * listed only when the credits plugin serves it (plugins/credits/speech.go, transcription.go):
 * published, priced, and, where its price counts output audio or tokens, with the staff figures
 * the hold needs. Prices are ours, in USD and in SAR at the effective rate, which OpenRouter's
 * speech list does not carry.
 */

/** The rates a speech or transcription price is shown by, with the gateway's name for each. */
const AUDIO_RATES = {
  input_character: "input_cost_per_character",
  input_second: "input_cost_per_second",
  output_second: "output_cost_per_second",
  input_audio_token: "input_cost_per_audio_token",
  output_audio_token: "output_cost_per_audio_token",
} as const;

export type AudioPricing = Partial<
  Record<keyof typeof AUDIO_RATES | "prompt" | "completion", string>
>;

/** One speech model, in OpenRouter's speech list shape, with our prices. */
export interface SpeechModel {
  id: string;
  name: string;
  description: string;
  created: number | null;
  input_modalities: { type: "text" }[];
  output_modalities: SpeechOutput[];
  endpoints: {
    provider_name: string;
    provider_slug: string;
    input_modalities: { type: "text" }[];
    output_modalities: SpeechOutput[];
  }[];
  pricing: AudioPricing;
  pricing_sar: AudioPricing;
  usd_to_sar_rate: string;
}

/** What a speech request may set, as OpenRouter describes it; the voices are the provider's. */
interface SpeechOutput {
  type: "speech";
  supported_parameters: {
    voice: { type: "unknown" };
    instructions: { type: "unknown" };
  };
}

/** One transcription model, in the general list's shape, with our prices. */
export interface TranscriptionModel {
  id: string;
  name: string;
  description: string;
  created: number | null;
  architecture: {
    modality: string;
    input_modalities: string[];
    output_modalities: string[];
  };
  pricing: AudioPricing;
  pricing_sar: AudioPricing;
  usd_to_sar_rate: string;
}

const SPEECH_OUTPUT: SpeechOutput = {
  type: "speech",
  supported_parameters: {
    voice: { type: "unknown" },
    instructions: { type: "unknown" },
  },
};

const rateOf = (price: ModelPriceVersion, name: string) => {
  const value = price.otherRates[name];
  return value === undefined || Number(value) === 0 ? undefined : value;
};

/** The price in USD and SAR: the audio rates the row has, and its token rates where it has them. */
const pricingOf = (price: ModelPriceVersion, rateE6: number) => {
  const usd: AudioPricing = {};
  for (const [field, name] of Object.entries(AUDIO_RATES)) {
    const value = rateOf(price, name);
    if (value !== undefined) {
      usd[field as keyof typeof AUDIO_RATES] = value;
    }
  }
  if (price.inputUsd !== null && Number(price.inputUsd) > 0)
    usd.prompt = price.inputUsd;
  if (price.outputUsd !== null && Number(price.outputUsd) > 0)
    usd.completion = price.outputUsd;
  const sar = Object.fromEntries(
    Object.entries(usd).map(([field, value]) => [
      field,
      usdToSar(value, rateE6),
    ]),
  ) as AudioPricing;
  return {
    pricing: usd,
    pricing_sar: sar,
    usd_to_sar_rate: formatRateE6(rateE6),
  };
};

/**
 * Whether the credits plugin serves a speech model: priced, and its output bounded if priced, by
 * the staff's figure or by the model's own most output where the price list knows it (speech.go).
 */
const servesSpeech = (
  record: PublishedModel,
  price: ModelPriceVersion,
  maxOutputTokens = 0,
) => {
  const byCharacter = rateOf(price, AUDIO_RATES.input_character) !== undefined;
  const byOutput =
    rateOf(price, AUDIO_RATES.output_audio_token) !== undefined ||
    rateOf(price, AUDIO_RATES.output_second) !== undefined ||
    Number(price.outputUsd ?? 0) > 0;
  const bounded =
    record.speechOutputTokensPer1kChars !== null ||
    record.speechSecondsPer1kChars !== null ||
    maxOutputTokens > 0;
  return (
    (byCharacter || byOutput || Number(price.inputUsd ?? 0) > 0) &&
    (!byOutput || bounded)
  );
};

/** Whether the credits plugin serves a transcription model: by the second, or by tokens with figures. */
const servesTranscription = (
  record: PublishedModel,
  price: ModelPriceVersion,
) => {
  const byTokens =
    rateOf(price, AUDIO_RATES.input_audio_token) !== undefined ||
    Number(price.inputUsd ?? 0) > 0;
  const bounded =
    record.transcriptionAudioTokensPerMinute !== null &&
    record.transcriptionOutputTokensPerMinute !== null;
  return !byTokens || bounded;
};

interface AudioCatalog {
  speech: SpeechModel[];
  transcription: TranscriptionModel[];
}

let cached: { at: number; catalog: AudioCatalog } | undefined;

/** For tests: forget the cached audio models. */
export const clearAudioModelCache = () => {
  cached = undefined;
};

const createdOf = (record: PublishedModel, model: GatewayModel) =>
  record.releasedOn === null
    ? (model.created ?? null)
    : Date.parse(`${record.releasedOn}T00:00:00Z`) / 1000;

const newestFirst = (
  a: { created: number | null; id: string },
  b: { created: number | null; id: string },
) => (b.created ?? -1) - (a.created ?? -1) || a.id.localeCompare(b.id);

/**
 * The speech and transcription models the gateway serves, each once, newest first. With an access
 * that names provider keys (an organization's data policy, ADR 0015), only those its keys serve,
 * as the general list does; only the full list is cached.
 */
export const listAudioModels = async (
  gateway: GatewayClient = getGateway(),
  now = Date.now(),
  access: VirtualKeyAccess = { allowAll: true },
): Promise<AudioCatalog> => {
  if (access.allowAll && cached && now - cached.at < CACHE_MS) {
    return cached.catalog;
  }
  const allowedKeys = access.allowAll
    ? undefined
    : new Set(access.providers.flatMap((provider) => provider.keyIds));
  if (allowedKeys?.size === 0) {
    return { speech: [], transcription: [] };
  }
  const [served, settings, prices, published, providers] = await Promise.all([
    gateway.listModels(allowedKeys ? [...allowedKeys] : undefined),
    getPricingSettings(),
    currentProviderPrices(),
    getPublishedByPair(),
    db
      .select({ id: catalogProvider.id, name: catalogProvider.displayName })
      .from(catalogProvider),
  ]);
  const listed = allowedKeys
    ? served.filter((model) =>
        model.accessible_by_keys?.some((keyId) => allowedKeys.has(keyId)),
      )
    : served;
  const nameOf = new Map(providers.map((p) => [p.id, p.name]));
  const rateE6 = settings.effectiveUsdToSarRateE6;
  const speech = new Map<string, SpeechModel>();
  const transcription = new Map<string, TranscriptionModel>();
  for (const model of listed) {
    const record = published.get(model.provider, model.name);
    const price = prices.get(model.provider, model.name);
    if (model.is_deprecated || !record || !price) {
      continue;
    }
    const endpoint = {
      provider_name: nameOf.get(model.provider) ?? model.provider,
      provider_slug: model.provider,
      input_modalities: [{ type: "text" as const }],
      output_modalities: [SPEECH_OUTPUT],
    };
    if (
      isSpeechOnly(record) &&
      servesSpeech(record, price, model.max_output_tokens)
    ) {
      const known = speech.get(record.id);
      // one model per catalog id, with every provider that serves it; the price is the endpoint's
      // its id names, as the general list's (C10, until routing between providers, C5)
      if (known) {
        known.endpoints.push(endpoint);
        if (record.id.startsWith(`${model.provider}/`))
          Object.assign(known, pricingOf(price, rateE6));
        continue;
      }
      speech.set(record.id, {
        id: record.id,
        name: record.name,
        description: record.description,
        created: createdOf(record, model),
        input_modalities: [{ type: "text" }],
        output_modalities: [SPEECH_OUTPUT],
        endpoints: [endpoint],
        ...pricingOf(price, rateE6),
      });
    } else if (
      isTranscription(record, price) &&
      servesTranscription(record, price)
    ) {
      if (
        transcription.has(record.id) &&
        !record.id.startsWith(`${model.provider}/`)
      ) {
        continue;
      }
      transcription.set(record.id, {
        id: record.id,
        name: record.name,
        description: record.description,
        created: createdOf(record, model),
        architecture: {
          modality: `${record.inputModalities.join("+")}->${record.outputModalities.join("+")}`,
          input_modalities: record.inputModalities,
          output_modalities: record.outputModalities,
        },
        ...pricingOf(price, rateE6),
      });
    }
  }
  const catalog = {
    speech: [...speech.values()].sort(newestFirst),
    transcription: [...transcription.values()].sort(newestFirst),
  };
  if (access.allowAll) {
    cached = { at: now, catalog };
  }
  return catalog;
};
