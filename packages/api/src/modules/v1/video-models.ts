import { getGateway } from "@workspace/gateway-client/server";
import { formatRateE6 } from "@workspace/shared/utils";

import { getPublishedByPair } from "../catalog/models";
import { currentProviderPrices } from "../model-prices/catalog";
import { usdToSar } from "../model-prices/rates";
import { getPricingSettings } from "../pricing/pricing";
import { CACHE_MS } from "./models";

import type { ModelPriceVersion } from "../model-prices/prices";
import type {
  GatewayClient,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

/**
 * The video models on offer (C8, docs/platform/plans/videos.md), OpenRouter's
 * GET /api/v1/videos/models: each with the durations, sizes, resolutions and aspect ratios its
 * videos are made in, and its prices per second of video (`pricing_skus`, USD strings as
 * OpenRouter's, and in SAR at the effective rate). A model is listed only when the credits plugin
 * makes its videos (plugins/credits/video.go): published, from a provider whose video bill is
 * proven, with staff's durations and sizes, and a video rate.
 */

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

/** The resolution a size is, by its short edge (`1280x720` is 720p), as the engine bands it. */
export const resolutionOf = (size: string) => {
  const [width = 0, height = 0] = size.split("x").map(Number);
  const edge = Math.min(width, height);
  return edge >= 2160 ? "4K" : `${edge}p`;
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** A size's aspect ratio, reduced (`1280x720` is 16:9). */
export const aspectRatioOf = (size: string) => {
  const [width = 1, height = 1] = size.split("x").map(Number);
  const d = gcd(width, height) || 1;
  return `${width / d}:${height / d}`;
};

const rateOf = (price: ModelPriceVersion, name: string) => {
  const value = price.otherRates[name];
  return value === undefined || Number(value) === 0 ? undefined : value;
};

export interface VideoModel {
  id: string;
  name: string;
  description: string | null;
  supported_durations: number[];
  supported_sizes: string[];
  supported_resolutions: string[];
  supported_aspect_ratios: string[];
  pricing_skus: Record<string, string>;
  pricing_skus_sar: Record<string, string>;
  usd_to_sar_rate: string;
}

let cached: { at: number; models: VideoModel[] } | undefined;

export const listVideoModels = async (
  gateway: GatewayClient = getGateway(),
  now = Date.now(),
  access: VirtualKeyAccess = { allowAll: true },
): Promise<VideoModel[]> => {
  if (access.allowAll && cached && now - cached.at < CACHE_MS) {
    return cached.models;
  }
  const allowedKeys = access.allowAll
    ? undefined
    : new Set(access.providers.flatMap((provider) => provider.keyIds));
  if (allowedKeys?.size === 0) {
    return [];
  }
  const [served, settings, prices, published] = await Promise.all([
    gateway.listModels(allowedKeys ? [...allowedKeys] : undefined),
    getPricingSettings(),
    currentProviderPrices(),
    getPublishedByPair(),
  ]);
  const rateE6 = settings.effectiveUsdToSarRateE6;
  const models = new Map<string, VideoModel>();
  for (const model of served) {
    if (
      model.is_deprecated ||
      !VIDEO_PROVIDERS.has(model.provider) ||
      (allowedKeys &&
        !model.accessible_by_keys?.some((keyId) => allowedKeys.has(keyId)))
    ) {
      continue;
    }
    const record = published.get(model.provider, model.name);
    const price = prices.get(model.provider, model.name);
    if (
      !record ||
      !price ||
      !record.outputModalities.includes("video") ||
      !record.videoDurations?.length ||
      !record.videoSizes?.length ||
      models.has(record.id)
    ) {
      continue;
    }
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
    if (Object.keys(skus).length === 0) {
      continue;
    }
    models.set(record.id, {
      id: record.id,
      name: record.name,
      description: record.description,
      supported_durations: record.videoDurations,
      supported_sizes: record.videoSizes,
      supported_resolutions: [...new Set(record.videoSizes.map(resolutionOf))],
      supported_aspect_ratios: [
        ...new Set(record.videoSizes.map(aspectRatioOf)),
      ],
      pricing_skus: skus,
      pricing_skus_sar: Object.fromEntries(
        Object.entries(skus).map(([sku, value]) => [
          sku,
          usdToSar(value, rateE6),
        ]),
      ),
      usd_to_sar_rate: formatRateE6(rateE6),
    });
  }
  const list = [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (access.allowAll) {
    cached = { at: now, models: list };
  }
  return list;
};
