import { getGateway } from "@workspace/gateway-client/server";

import { currentProviderPrices } from "../model-prices/catalog";
import { getCatalogSettings } from "./settings";

import type { ModelPriceVersion } from "../model-prices/prices";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * What a model still needs before it can be offered, besides being published: the rules the
 * credits plugin serves by (plugins/credits: images.go, speech.go, transcription.go, video.go,
 * free.go), decided once. The public lists (`v1/models.ts`, `v1/audio-models.ts`,
 * `v1/video-models.ts`) list an endpoint only when `whatEndpointNeeds` is empty, and the admin
 * catalog list and model page show staff the same answer (`whatModelsNeed`), so the two cannot disagree.
 */

export type OfferNeed =
  | "endpoint"
  | "not_served"
  | "price"
  | "zero_price"
  | "image_tokens"
  | "speech_output"
  | "transcription_tokens"
  | "video_provider"
  | "video_options"
  | "video_second_rate";

/** One endpoint of a catalog model: the model's own fields with the endpoint's staff figures. */
export interface OfferRecord {
  provider: string;
  inputModalities: string[];
  outputModalities: string[];
  isFree: boolean;
  imageOutputTokensMax: number | null;
  speechOutputTokensPer1kChars: number | null;
  speechSecondsPer1kChars: number | null;
  transcriptionAudioTokensPerMinute: number | null;
  transcriptionOutputTokensPerMinute: number | null;
  videoDurations: number[] | null;
  videoSizes: string[] | null;
}

/** The providers whose videos the credits plugin makes (its `videoProviders`). */
const VIDEO_PROVIDERS = new Set(["openai", "gemini"]);

/** The rates a video is priced by, as `pricing_skus` names them, with the gateway's name for each. */
const VIDEO_RATES = {
  duration_seconds: "output_cost_per_video_per_second",
  duration_seconds_480p: "output_cost_per_video_per_second_480p",
  duration_seconds_720p: "output_cost_per_video_per_second_720p",
  duration_seconds_1024p: "output_cost_per_video_per_second_1024p",
  duration_seconds_1080p: "output_cost_per_video_per_second_1080p",
  duration_seconds_4k: "output_cost_per_video_per_second_4k",
} as const;

const IMAGE_TOKEN_RATE = "output_cost_per_image_token";

/** A rate of the price by the gateway's name, when it is set and not 0. */
export const rateOf = (price: ModelPriceVersion, name: string) => {
  const value = price.otherRates[name];
  return value === undefined || Number(value) === 0 ? undefined : value;
};

/** A video model's prices per second of video, by `pricing_skus` name. */
export const videoSkus = (price: ModelPriceVersion) => {
  const skus: Record<string, string> = {};
  for (const [sku, name] of Object.entries(VIDEO_RATES)) {
    const value = rateOf(price, name);
    if (value !== undefined) {
      skus[sku] = value;
    }
  }
  // a row priced per second of any output names it so (the engine's last fallback)
  const perSecond = rateOf(price, "output_cost_per_second");
  if (perSecond !== undefined && skus.duration_seconds === undefined) {
    skus.duration_seconds = perSecond;
  }
  return skus;
};

/** An image model is priced when any output image rate is set: per image, size, quality, pixel or token. */
const imageOutputRates = (price: ModelPriceVersion) =>
  Object.entries(price.otherRates).filter(
    ([name]) =>
      name.startsWith("output_cost_per_image") ||
      name === "output_cost_per_pixel",
  );

/** Nothing to pay: prompt, completion, cache read and every output image rate all 0. */
export const isZeroPrice = (price: ModelPriceVersion) =>
  Number(price.inputUsd) === 0 &&
  Number(price.outputUsd) === 0 &&
  (price.cacheReadUsd === null || Number(price.cacheReadUsd) === 0) &&
  imageOutputRates(price).every(([, rate]) => Number(rate) === 0);

/**
 * The list a model belongs on. Video: it makes video, or staff set its durations (it then takes
 * video requests only, plugins/credits). Speech: audio out and no text. Transcription: audio in,
 * text alone out, and either priced by the second of audio heard or, for one priced by tokens
 * (Gemini's), given staff's transcription figure, which a chat model that hears audio never has.
 */
export const kindOf = (record: OfferRecord, price: ModelPriceVersion) => {
  if (
    record.outputModalities.includes("video") ||
    record.videoDurations?.length
  ) {
    return "video";
  }
  if (
    record.outputModalities.includes("audio") &&
    !record.outputModalities.includes("text")
  ) {
    return "speech";
  }
  if (
    record.inputModalities.includes("audio") &&
    record.outputModalities.length === 1 &&
    record.outputModalities[0] === "text" &&
    (price.otherRates.input_cost_per_second !== undefined ||
      record.transcriptionAudioTokensPerMinute !== null)
  ) {
    return "transcription";
  }
  return "general";
};

/** What one endpoint, listed by the gateway, still needs before the credits plugin serves it. */
export const whatEndpointNeeds = (
  record: OfferRecord,
  price: ModelPriceVersion | undefined,
  context: { maxOutputTokens?: number; isFreeModelsEnabled?: boolean } = {},
): OfferNeed[] => {
  if (!price) {
    return ["price"];
  }
  const kind = kindOf(record, price);
  if (kind === "video") {
    // from a provider whose video bill is proven, with staff's durations and sizes, and a rate
    // per second of video for the hold (video.go)
    return [
      ...(VIDEO_PROVIDERS.has(record.provider)
        ? []
        : ["video_provider" as const]),
      ...(record.videoDurations?.length && record.videoSizes?.length
        ? []
        : ["video_options" as const]),
      ...(Object.keys(videoSkus(price)).length
        ? []
        : ["video_second_rate" as const]),
    ];
  }
  if (kind === "speech") {
    // priced, and its output bounded if priced: by the staff's figure or by the model's own
    // most output where the price list knows it (speech.go)
    const byOutput =
      rateOf(price, "output_cost_per_audio_token") !== undefined ||
      rateOf(price, "output_cost_per_second") !== undefined ||
      Number(price.outputUsd ?? 0) > 0;
    if (
      !byOutput &&
      rateOf(price, "input_cost_per_character") === undefined &&
      !(Number(price.inputUsd ?? 0) > 0)
    ) {
      return ["price"];
    }
    const isBounded =
      record.speechOutputTokensPer1kChars !== null ||
      record.speechSecondsPer1kChars !== null ||
      (context.maxOutputTokens ?? 0) > 0;
    return byOutput && !isBounded ? ["speech_output"] : [];
  }
  if (kind === "transcription") {
    // by the second, or by tokens with both of staff's figures (transcription.go)
    const byTokens =
      rateOf(price, "input_cost_per_audio_token") !== undefined ||
      Number(price.inputUsd ?? 0) > 0;
    const isBounded =
      record.transcriptionAudioTokensPerMinute !== null &&
      record.transcriptionOutputTokensPerMinute !== null;
    return byTokens && !isBounded ? ["transcription_tokens"] : [];
  }
  // a model without prompt and completion prices, or an image model without an output image
  // price, is not offered: the credits plugin refuses what it cannot price
  if (
    (price.inputUsd === null || price.outputUsd === null) &&
    imageOutputRates(price).length === 0
  ) {
    return ["price"];
  }
  // an image model (no text out) priced by the tokens its answers report, at its image token rate
  // or its text output rate where it has none, is served only once staff set the most tokens of
  // one image (images.go)
  const isImageTokenPriced =
    record.outputModalities.includes("image") &&
    !record.outputModalities.includes("text") &&
    (Number(price.otherRates[IMAGE_TOKEN_RATE] ?? 0) > 0 ||
      Number(price.outputUsd ?? 0) > 0);
  return [
    ...(isImageTokenPriced && record.imageOutputTokensMax === null
      ? ["image_tokens" as const]
      : []),
    // a price of 0 only when staff marked the model free, and free models only while they are
    // switched on (free.go)
    ...(isZeroPrice(price) && !(record.isFree && context.isFreeModelsEnabled)
      ? ["zero_price" as const]
      : []),
  ];
};

type ModelPart = Pick<
  OfferRecord,
  "inputModalities" | "outputModalities" | "isFree"
>;
type EndpointPart = Omit<OfferRecord, keyof ModelPart> & {
  providerModel: string;
};

/**
 * Reads what the gateway serves, the prices and the settings once, and answers what a catalog
 * model still needs before it can be offered, whatever its status: nothing when any of its
 * endpoints needs nothing, as one endpoint is enough to list it. A model the gateway marks
 * deprecated is served like any other (the engine keeps its datasheet's deprecated models
 * callable, framework/modelcatalog/models.go), so it is offered until staff hide it.
 */
export const whatModelsNeed = async (gateway: GatewayClient = getGateway()) => {
  const [listed, prices, settings] = await Promise.all([
    gateway.listModels(),
    currentProviderPrices(),
    getCatalogSettings(),
  ]);
  return (model: ModelPart, endpoints: EndpointPart[]): OfferNeed[] => {
    if (endpoints.length === 0) {
      return ["endpoint"];
    }
    const needs = endpoints.map((endpoint): OfferNeed[] => {
      const served = listed.find(
        (served) =>
          served.provider === endpoint.provider &&
          served.name.toLowerCase() === endpoint.providerModel.toLowerCase(),
      );
      return served
        ? whatEndpointNeeds(
            { ...model, ...endpoint },
            prices.get(endpoint.provider, endpoint.providerModel),
            {
              maxOutputTokens: served.max_output_tokens,
              isFreeModelsEnabled: settings.isFreeModelsEnabled,
            },
          )
        : ["not_served"];
    });
    return needs.some((need) => need.length === 0)
      ? []
      : [...new Set(needs.flat())];
  };
};
