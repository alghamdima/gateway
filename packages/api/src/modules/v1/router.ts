import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";

import { listsOfKey } from "../access-policies/applied";
import { getGeneration } from "../activity/generations";
import { batchesRouter } from "../batches/router";
import { getModelPage } from "../catalog/model-page";
import { accessForOrganization } from "../data-policy/policy";
import { authenticateManagementKey } from "../management-keys/management-keys";
import { videosRouter } from "../videos/router";
import { listAudioModels } from "./audio-models";
import {
  AUTH_MESSAGES,
  authenticateKey,
  KEY_REMEDY_HINTS,
  readKey,
} from "./auth";
import { apiError } from "./errors";
import {
  MANAGEMENT_KEY_NEEDED_HINT,
  managementKeyNotSent,
  managementKeyRefused,
  managementKeysApi,
} from "./keys";
import { listPublicModels } from "./models";
import { describeCredits, describeKey } from "./queries";
import { listVideoModels } from "./video-models";

import type { SpeechModel } from "./audio-models";
import type { CallingKey, KeyRefusal } from "./auth";

/** What the gateway puts before a request id to make the public generation id (lib.GenerationID). */
const GENERATION_ID_PREFIX = "gen-";

/**
 * The OpenRouter-compatible endpoints the control plane answers
 * (docs/platform/PLAN.md, step 8.2). The model endpoints themselves are the
 * gateway's. Errors use the product's error contract, OpenRouter's shape
 * (SPEC API-08, docs/platform/api-errors.md): { error: { code, message,
 * metadata? } }, with metadata on refusals the caller can act on.
 */

/** Seconds to wait when the gateway is briefly unreachable. */
const CATALOG_RETRY_AFTER_SECONDS = 5;

/** 401 for a key that is missing, malformed, unknown, disabled or expired. */
const keyRefused = ({ message, reason }: KeyRefusal) =>
  apiError(401, message, {
    limit_source: "key",
    reason,
    remedy_hint: KEY_REMEDY_HINTS[reason],
  });

const enforceKey = createMiddleware<{ Variables: { key: CallingKey } }>(
  async (c, next) => {
    const sent = readKey({
      authorization: c.req.header("authorization"),
      apiKey: c.req.header("x-api-key"),
    });
    if ("message" in sent) {
      return keyRefused(sent);
    }
    const result = await authenticateKey(sent.key);
    if (!result.isAuthenticated) {
      return keyRefused(result);
    }
    c.set("key", result.key);
    return next();
  },
);

/** SAR per 1M tokens back to a price per token in the currency of `rate` (1 for SAR), as a decimal string. */
const perToken = (sarPerMillion: number | null, rate: number) =>
  sarPerMillion === null ? null : String(sarPerMillion / rate / 1_000_000);

/**
 * Who asks a list route: nobody (the public catalog) or a valid key. Anything
 * else is refused rather than shown the whole catalog.
 */
const listCaller = async (
  headers: Headers,
): Promise<{ refusal: Response } | { key: CallingKey | undefined }> => {
  const sent = readKey({
    authorization: headers.get("authorization") ?? undefined,
    apiKey: headers.get("x-api-key") ?? undefined,
  });
  if ("message" in sent && sent.message !== AUTH_MESSAGES.missing) {
    return { refusal: keyRefused(sent) };
  }
  const caller = "key" in sent ? await authenticateKey(sent.key) : undefined;
  if (caller && !caller.isAuthenticated) {
    return { refusal: keyRefused(caller) };
  }
  return { key: caller?.key };
};

/**
 * What a key's lists are narrowed by: its organization's data policy
 * (ADR 0015) and the access policies on the key, its maker and its workspace.
 */
const scopeOf = async (key: CallingKey | undefined) => {
  if (!key) {
    return {};
  }
  const [access, lists] = await Promise.all([
    accessForOrganization(key.organizationId),
    listsOfKey(key.organizationId, key),
  ]);
  return {
    access,
    lists: lists.models || lists.providers ? lists : undefined,
  };
};

export const v1Router = new Hono<{ Variables: { key: CallingKey } }>()
  // public, as OpenRouter's: no key needed to see models and prices. With a
  // key, the list is what that organization's data policy can reach (ADR 0015);
  // a key that is not valid is refused rather than shown the whole catalog.
  .get("/models", async (c) => {
    const caller = await listCaller(c.req.raw.headers);
    if ("refusal" in caller) {
      return caller.refusal;
    }
    try {
      const { access, lists } = await scopeOf(caller.key);
      const general = await listPublicModels(
        undefined,
        undefined,
        access,
        lists,
      );
      // OpenRouter's filter: speech and transcription models are listed only when asked for
      // (C8); any other value keeps the models whose output includes it
      const wanted = c.req
        .query("output_modalities")
        ?.split(",")
        .map((m) => m.trim());
      if (!wanted?.length) {
        return c.json(general);
      }
      // the speech and transcription models under the same data policy as the rest
      const audio = await listAudioModels(undefined, undefined, access, lists);
      const all = wanted.includes("all");
      return c.json({
        data: [
          ...general.data.filter(
            (model) =>
              all ||
              model.architecture.output_modalities.some((m) =>
                wanted.includes(m),
              ),
          ),
          ...(all || wanted.includes("speech")
            ? audio.speech.map(asGeneral)
            : []),
          ...(all || wanted.includes("transcription")
            ? audio.transcription
            : []),
        ],
      });
    } catch (error) {
      if (
        error instanceof GatewayError ||
        error instanceof GatewayNotConfiguredError
      ) {
        logger.error(error);
        return apiError(
          503,
          "The model catalog is unavailable. Try again shortly.",
          {
            limit_source: "service",
            reason: "catalog_unavailable",
            remedy_hint:
              "A temporary problem on our side. Retry after the number of seconds in Retry-After.",
          },
          CATALOG_RETRY_AFTER_SECONDS,
        );
      }
      throw error;
    }
  })
  // the video models, as OpenRouter's GET /api/v1/videos/models (C8): public, and with a key
  // only what the key may use, as the general list
  .get("/videos/models", async (c) => {
    const caller = await listCaller(c.req.raw.headers);
    if ("refusal" in caller) {
      return caller.refusal;
    }
    try {
      const { access, lists } = await scopeOf(caller.key);
      return c.json({
        data: await listVideoModels(undefined, undefined, access, lists),
      });
    } catch (error) {
      return catalogUnavailable(error);
    }
  })
  // the speech models, as OpenRouter's GET /api/v1/audio/speech/models (C8): public, and with a
  // key only what the key may use
  .get("/audio/speech/models", async (c) => {
    const caller = await listCaller(c.req.raw.headers);
    if ("refusal" in caller) {
      return caller.refusal;
    }
    try {
      const { access, lists } = await scopeOf(caller.key);
      return c.json({
        data: (await listAudioModels(undefined, undefined, access, lists))
          .speech,
      });
    } catch (error) {
      return catalogUnavailable(error);
    }
  })
  .get("/audio/speech/models/:author/:slug", async (c) => {
    const id = `${c.req.param("author")}/${c.req.param("slug")}`;
    try {
      const model = (await listAudioModels()).speech.find((m) => m.id === id);
      if (!model) {
        return apiError(404, "No speech model with this id is offered.", {
          limit_source: "service",
          reason: "model_not_found",
          remedy_hint:
            "List the speech models on offer with GET /api/v1/audio/speech/models.",
        });
      }
      return c.json(model);
    } catch (error) {
      return catalogUnavailable(error);
    }
  })
  // one model's endpoints, as OpenRouter's GET /api/v1/models/{author}/{slug}/endpoints (API-03):
  // public, with the price and the last 3 days' latency, throughput and uptime of each
  .get("/models/:author/:slug/endpoints", async (c) => {
    const id = `${c.req.param("author")}/${c.req.param("slug")}`;
    let page: Awaited<ReturnType<typeof getModelPage>>;
    try {
      page = await getModelPage(id);
    } catch (error) {
      if (
        error instanceof GatewayError ||
        error instanceof GatewayNotConfiguredError
      ) {
        logger.error(error);
        return apiError(
          503,
          "The model catalog is unavailable. Try again shortly.",
          {
            limit_source: "service",
            reason: "catalog_unavailable",
            remedy_hint:
              "A temporary problem on our side. Retry after the number of seconds in Retry-After.",
          },
          CATALOG_RETRY_AFTER_SECONDS,
        );
      }
      throw error;
    }
    // a speech, transcription or video model is on its own list: its rates are not token prices
    if (!page || page.media) {
      return apiError(404, `Model ${id} is not offered.`, {
        limit_source: "catalog",
        reason: "model_not_found",
        remedy_hint: "List the models on offer with GET /api/v1/models.",
      });
    }
    const { model } = page;
    const rate = Number(model.usd_to_sar_rate);
    return c.json({
      data: {
        id: model.id,
        name: model.name,
        created: model.created,
        description: model.description,
        architecture: model.architecture,
        endpoints: page.endpoints.map((endpoint) => ({
          name: `${endpoint.provider} | ${endpoint.providerModel}`,
          model_name: model.name,
          provider_name: endpoint.provider,
          tag: endpoint.serviceTier
            ? `${endpoint.provider}/${endpoint.serviceTier}`
            : endpoint.provider,
          context_length: model.context_length,
          max_completion_tokens: model.top_provider.max_completion_tokens,
          pricing: {
            prompt: perToken(endpoint.pricing.inputSarPerMillion, rate),
            completion: perToken(endpoint.pricing.outputSarPerMillion, rate),
            input_cache_read: perToken(
              endpoint.pricing.cacheReadSarPerMillion,
              rate,
            ),
          },
          pricing_sar: {
            prompt: perToken(endpoint.pricing.inputSarPerMillion, 1),
            completion: perToken(endpoint.pricing.outputSarPerMillion, 1),
            input_cache_read: perToken(
              endpoint.pricing.cacheReadSarPerMillion,
              1,
            ),
          },
          // null below the catalog's minimum of calls, never estimated
          uptime_last_3d: endpoint.summary.uptime,
          latency_last_3d_ms: endpoint.summary.latencyMs,
          throughput_last_3d: endpoint.summary.throughput,
        })),
      },
    });
  })
  // a management key's routes (KEYS-07): registered before the API keys' own, which never see one
  .route("/keys", managementKeysApi)
  // OpenRouter's Batch API (C8): every route with the caller's key
  .use("/batches", enforceKey)
  .use("/batches/*", enforceKey)
  .route("/batches", batchesRouter)
  // OpenRouter's Video API (C8): every route with the caller's key (the model list is public)
  .use("/videos", enforceKey)
  .use("/videos/*", enforceKey)
  .route("/videos", videosRouter)
  .use("/key", enforceKey)
  .use("/generation", enforceKey)
  .get("/key", async (c) => c.json(await describeKey(c.var.key)))
  // as OpenRouter's: a management key of the whole organization, read-only or not
  // (docs/platform/plans/openrouter-alignment.md, A3)
  .get("/credits", async (c) => {
    const sent = readKey({ authorization: c.req.header("authorization") });
    if ("message" in sent) {
      return managementKeyNotSent(sent);
    }
    const result = await authenticateManagementKey(sent.key);
    if (result.isAuthenticated) {
      return result.key.workspaceId
        ? apiError(
            403,
            "This management key is for one workspace; credits belong to the organization.",
            {
              limit_source: "management_key",
              reason: "organization_key_needed",
              remedy_hint:
                "Use a management key made for the whole organization.",
            },
          )
        : c.json(await describeCredits(result.key.organizationId));
    }
    if (result.reason !== "key_invalid") {
      return managementKeyRefused(result);
    }
    // not a management key: an API key is told so, with 403 where no key at all is 401
    const apiKey = await authenticateKey(sent.key);
    if (apiKey.isAuthenticated) {
      return apiError(403, "This route takes a management key.", {
        limit_source: "management_key",
        reason: "management_key_required",
        remedy_hint: MANAGEMENT_KEY_NEEDED_HINT,
      });
    }
    return apiKey.reason === "key_invalid"
      ? managementKeyRefused(result)
      : keyRefused(apiKey);
  })
  // any key of the organization may read its requests, as OpenRouter's
  .get("/generation", async (c) => {
    const id = c.req.query("id")?.trim();
    if (!id) {
      return apiError(400, "Missing the id query parameter");
    }
    // the id an answer carries is the gateway's request id behind "gen-" (X-Generation-Id), the
    // ledger's reference; the bare id, as the dashboard shows it, is read too
    const reference = id.startsWith(GENERATION_ID_PREFIX)
      ? id.slice(GENERATION_ID_PREFIX.length)
      : id;
    const generation = await getGeneration(c.var.key.organizationId, reference);
    return generation
      ? c.json({
          data: {
            ...generation,
            id: GENERATION_ID_PREFIX + generation.id,
            request_id: GENERATION_ID_PREFIX + generation.request_id,
          },
        })
      : apiError(404, "Generation not found");
  });

/** A speech model in the general list's shape, for GET /api/v1/models?output_modalities=speech. */
const asGeneral = (model: SpeechModel) => ({
  id: model.id,
  name: model.name,
  description: model.description,
  created: model.created,
  architecture: {
    modality: "text->audio",
    input_modalities: ["text"],
    output_modalities: ["audio"],
  },
  pricing: model.pricing,
  pricing_sar: model.pricing_sar,
  usd_to_sar_rate: model.usd_to_sar_rate,
});

/** The catalog could not be read from the gateway: 503, as GET /api/v1/models answers. */
const catalogUnavailable = (error: unknown) => {
  if (
    error instanceof GatewayError ||
    error instanceof GatewayNotConfiguredError
  ) {
    logger.error(error);
    return apiError(
      503,
      "The model catalog is unavailable. Try again shortly.",
      {
        limit_source: "service",
        reason: "catalog_unavailable",
        remedy_hint:
          "A temporary problem on our side. Retry after the number of seconds in Retry-After.",
      },
      CATALOG_RETRY_AFTER_SECONDS,
    );
  }
  throw error;
};
