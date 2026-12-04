import { and, eq, sql } from "@workspace/db";
import { creditLedgerEntry, video } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { generateId } from "@workspace/shared/utils";

import { getDataPolicy } from "../data-policy/policy";

import type { CreateVideoInput } from "../../schema/videos";
import type {
  GatewayClient,
  GatewayKeyAnswer,
} from "@workspace/gateway-client/server";

/**
 * Videos (C8, docs/platform/plans/videos.md), OpenRouter's API on /api/v1/videos: a job is asked
 * for, polled, and its video fetched. The gateway does the work with the customer's own key (it
 * holds what the video will cost, binds the video to the key, polls the provider and charges what
 * the made video cost); this module keeps the platform's record of each video and answers in
 * OpenRouter's shape: our `video-` id, a polling URL, OpenRouter's statuses, the content through
 * our own URL, and `usage.cost` in SAR from the ledger.
 */

export type VideoRow = typeof video.$inferSelect;

export type VideoAnswer =
  | { ok: true; status: 200 | 202; body: unknown }
  | {
      ok: false;
      status: number;
      message: string;
      metadata?: { limit_source: string; reason: string; remedy_hint: string };
    };

export interface CallingVideoKey {
  id: string;
  organizationId: string;
  virtualKeyId: string;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const providerOf = (model: string) => model.slice(0, model.indexOf("/"));

/** The engine's statuses in OpenRouter's words: a queued video is pending. */
const STATUS: Record<string, string> = {
  queued: "pending",
  in_progress: "in_progress",
  completed: "completed",
  failed: "failed",
};

const statusOf = (status: unknown, fallback: string) =>
  (typeof status === "string" && STATUS[status]) || fallback;

/** A gateway refusal or failure as the error contract (docs/platform/api-errors.md). */
const refusalOf = (answer: GatewayKeyAnswer): VideoAnswer => {
  const error = asRecord(asRecord(answer.body).error);
  const metadata = asRecord(error.metadata);
  return {
    ok: false,
    status: answer.status >= 400 ? answer.status : 502,
    message:
      typeof error.message === "string" && error.message
        ? error.message
        : "The video could not be reached at its provider. Try again shortly.",
    ...(typeof metadata.reason === "string"
      ? {
          metadata: {
            limit_source:
              typeof metadata.limit_source === "string"
                ? metadata.limit_source
                : "",
            reason: metadata.reason,
            remedy_hint:
              typeof metadata.remedy_hint === "string"
                ? metadata.remedy_hint
                : "",
          },
        }
      : {}),
  };
};

const notFound = (): VideoAnswer => ({
  ok: false,
  status: 404,
  message: "Video not found",
});

/**
 * The size a request names: `size` as it is, or `resolution` with `aspect_ratio` (720p at 16:9 is
 * 1280x720), the short edge the resolution and the long edge rounded to an even number of pixels.
 * Undefined when it names none: the model's default is made.
 */
export const sizeOf = (input: CreateVideoInput): string | undefined => {
  if (input.size) {
    return input.size;
  }
  if (!input.resolution) {
    return undefined;
  }
  const edge =
    input.resolution.toLowerCase() === "4k"
      ? 2160
      : Number.parseInt(input.resolution, 10);
  const [w = 16, h = 9] = (input.aspect_ratio ?? "16:9").split(":").map(Number);
  if (!Number.isFinite(edge) || edge <= 0 || !w || !h) {
    return undefined;
  }
  const long = Math.round((edge * Math.max(w, h)) / Math.min(w, h) / 2) * 2;
  return w >= h ? `${long}x${edge}` : `${edge}x${long}`;
};

/** The image a video starts from: its first frame, or its reference image. */
const imageOf = (input: CreateVideoInput) =>
  input.frame_images?.find((frame) => frame.frame_type === "first_frame")
    ?.image_url.url ?? input.input_references?.[0]?.image_url.url;

/** What the ledger charged a video, in micro-SAR; null until it is charged. */
const chargeOf = async (row: VideoRow) => {
  const [charged] = await db
    .select({
      amount: sql<string | null>`-sum(${creditLedgerEntry.amount})`,
      entries: sql<number>`count(*)::int`,
    })
    .from(creditLedgerEntry)
    .where(
      and(
        eq(creditLedgerEntry.organizationId, row.organizationId),
        eq(creditLedgerEntry.kind, "usage"),
        eq(creditLedgerEntry.reference, row.requestId),
      ),
    );
  return charged && charged.entries > 0 ? Number(charged.amount ?? 0) : null;
};

/** The job, OpenRouter's shape, from our record and the provider's latest word on it. */
const jobObject = async (
  row: VideoRow,
  provider: Record<string, unknown> | null,
  origin: string,
) => {
  const status = statusOf(provider?.status, row.status);
  const pollingUrl = `${origin}/api/v1/videos/${row.id}`;
  const error = asRecord(provider?.error);
  const charged = status === "completed" ? await chargeOf(row) : null;
  return {
    id: row.id,
    generation_id: `gen-${row.requestId}`,
    status,
    polling_url: pollingUrl,
    unsigned_urls:
      status === "completed" ? [`${pollingUrl}/content?index=0`] : [],
    expires_at:
      typeof provider?.expires_at === "number" ? provider.expires_at : null,
    ...(typeof provider?.progress === "number"
      ? { progress: provider.progress }
      : {}),
    // OpenRouter gives usage on a completed video only: what the ledger charged, in SAR
    ...(status === "completed"
      ? {
          usage:
            charged === null
              ? null
              : { cost: charged / 1_000_000, is_byok: false },
        }
      : {}),
    error:
      status === "failed"
        ? {
            message:
              typeof error.message === "string"
                ? error.message
                : "The video could not be made.",
          }
        : null,
  };
};

/** Asks for a video with the caller's key: 202 with its id and polling URL, or the refusal. */
export const createVideo = async (
  key: CallingVideoKey,
  authorization: string,
  input: CreateVideoInput,
  origin: string,
  gateway: GatewayClient = getGateway(),
): Promise<VideoAnswer> => {
  // a video waits at the provider until it is fetched: OpenRouter does not make videos under ZDR
  const policy = await getDataPolicy(key.organizationId, gateway);
  if (policy.requireZeroRetention) {
    return {
      ok: false,
      status: 403,
      message:
        "Your data policy requires zero retention, and a video is kept at the provider until it is fetched.",
      metadata: {
        limit_source: "data_policy",
        reason: "retention_not_allowed",
        remedy_hint: "Allow retention in the organization's data policy.",
      },
    };
  }
  const image = imageOf(input);
  if (image !== undefined && !image.startsWith("data:image/")) {
    return {
      ok: false,
      status: 400,
      message:
        "Images must be sent inline as data:image/...;base64 URIs: URLs are not fetched.",
    };
  }
  const size = sizeOf(input);
  const answer = await gateway.asKey(authorization, "POST", "/v1/videos", {
    model: input.model,
    prompt: input.prompt,
    ...(input.duration === undefined
      ? {}
      : { seconds: String(input.duration) }),
    ...(size === undefined ? {} : { size }),
    ...(image === undefined ? {} : { input_reference: image }),
    ...(input.seed === undefined ? {} : { seed: input.seed }),
  });
  const created = asRecord(answer.body);
  if (answer.status !== 200 || typeof created.id !== "string") {
    return refusalOf(answer);
  }
  const [row] = await db
    .insert(video)
    .values({
      id: `video-${generateId()}`,
      organizationId: key.organizationId,
      apiKeyId: key.id,
      virtualKeyId: key.virtualKeyId,
      provider: providerOf(input.model),
      providerVideoId: created.id,
      model: input.model,
      requestId: answer.requestId,
      status: statusOf(created.status, "pending"),
    })
    .returning();
  if (!row) {
    throw new Error("the video record was not written");
  }
  return {
    ok: true,
    status: 202,
    body: {
      id: row.id,
      polling_url: `${origin}/api/v1/videos/${row.id}`,
      status: row.status,
    },
  };
};

/** The caller's key's video: only the key that asked for a video reads it. */
const ownVideo = async (key: CallingVideoKey, id: string) => {
  const [row] = await db
    .select()
    .from(video)
    .where(
      and(
        eq(video.id, id),
        eq(video.organizationId, key.organizationId),
        eq(video.virtualKeyId, key.virtualKeyId),
      ),
    );
  return row;
};

/** Polls a video: the provider's word on it (which also has the gateway charge a made one). */
export const getVideo = async (
  key: CallingVideoKey,
  authorization: string,
  id: string,
  origin: string,
  gateway: GatewayClient = getGateway(),
): Promise<VideoAnswer> => {
  const row = await ownVideo(key, id);
  if (!row) {
    return notFound();
  }
  const answer = await gateway.asKey(
    authorization,
    "GET",
    `/v1/videos/${encodeURIComponent(row.providerVideoId)}`,
  );
  const provider = asRecord(answer.body);
  if (answer.status !== 200 || typeof provider.id !== "string") {
    // gone at the provider: our last word, as OpenRouter answers an expired job
    if (answer.status === 404 || answer.status === 410) {
      return {
        ok: true,
        status: 200,
        body: await jobObject({ ...row, status: "expired" }, null, origin),
      };
    }
    return refusalOf(answer);
  }
  const status = statusOf(provider.status, row.status);
  if (status !== row.status) {
    await db
      .update(video)
      .set({ status, updatedAt: new Date() })
      .where(eq(video.id, row.id));
    row.status = status;
  }
  return {
    ok: true,
    status: 200,
    body: await jobObject(row, provider, origin),
  };
};

/** The made video's bytes, passed on as they stream; null when there is no such video. */
export const videoContent = async (
  key: CallingVideoKey,
  authorization: string,
  id: string,
  gateway: GatewayClient = getGateway(),
): Promise<Response | null> => {
  const row = await ownVideo(key, id);
  if (!row) {
    return null;
  }
  return gateway.asKeyRaw(
    authorization,
    `/v1/videos/${encodeURIComponent(row.providerVideoId)}/content`,
  );
};
