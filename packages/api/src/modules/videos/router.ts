import { Hono } from "hono";

import { logger } from "@workspace/shared/logger";

import { publicOrigin } from "../../lib/public-origin";
import { createVideoSchema } from "../../schema/videos";
import { apiError } from "../v1/errors";
import { createVideo, getVideo, videoContent } from "./videos";

import type { CallingKey } from "../v1/auth";
import type { VideoAnswer } from "./videos";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * `/api/v1/videos` (C8), OpenRouter's Video API: ask for a video, poll it, fetch it. Every route
 * takes the caller's key (the v1 router checks it); the gateway is called with that same key. The
 * model list, `/api/v1/videos/models`, is the v1 router's, and public.
 */

const answer = (result: VideoAnswer) =>
  result.ok
    ? Response.json(result.body, { status: result.status })
    : apiError(
        result.status as ContentfulStatusCode,
        result.message,
        result.metadata,
      );

export const videosRouter = new Hono<{ Variables: { key: CallingKey } }>()
  // the gateway out of reach: the error contract, not an error page
  .onError((error) => {
    logger.error("videos: the gateway could not be reached", {
      error: error instanceof Error ? error.message : String(error),
    });
    return apiError(502, "Videos could not be reached. Try again shortly.");
  })
  .post("/", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const parsed = createVideoSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path.join(".") || "body";
      return apiError(
        400,
        issue?.code === "invalid_type" && issue.expected === "never"
          ? `${field} is not available.`
          : issue
            ? `${field}: ${issue.message}`
            : "Invalid video request",
      );
    }
    return answer(
      await createVideo(
        c.var.key,
        c.req.header("Authorization") ?? "",
        parsed.data,
        publicOrigin(c.req.url),
      ),
    );
  })
  .get("/:id", async (c) =>
    answer(
      await getVideo(
        c.var.key,
        c.req.header("Authorization") ?? "",
        c.req.param("id"),
        publicOrigin(c.req.url),
      ),
    ),
  )
  .get("/:id/content", async (c) => {
    // one video a job, as every provider offered makes
    if ((c.req.query("index") ?? "0") !== "0") {
      return apiError(404, "This job has one video, at index 0.");
    }
    const upstream = await videoContent(
      c.var.key,
      c.req.header("Authorization") ?? "",
      c.req.param("id"),
    );
    if (!upstream) {
      return apiError(404, "Video not found");
    }
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => "");
      let message =
        "The video is not ready, or is no longer kept by its provider.";
      try {
        const error = (JSON.parse(text) as { error?: { message?: unknown } })
          .error;
        if (typeof error?.message === "string" && error.message) {
          message = error.message;
        }
      } catch {
        // not JSON: the default message
      }
      return apiError(
        (upstream.status >= 400
          ? upstream.status
          : 502) as ContentfulStatusCode,
        message,
      );
    }
    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") ?? "video/mp4",
    });
    const length = upstream.headers.get("content-length");
    if (length) {
      headers.set("Content-Length", length);
    }
    return new Response(upstream.body, { status: 200, headers });
  });
