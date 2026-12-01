import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import { createVideoSchema } from "../../../schema/videos";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayClient,
  GatewayKeyAnswer,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// OpenRouter's Video API on /api/v1/videos (C8): the gateway makes the video with the customer's own
// key; this module keeps the record and answers in OpenRouter's shape. The gateway here answers as
// the real one does (proven through the binary in plugins/credits,
// TestEndToEnd_AVideoIsHeldThenChargedWhatItCost).
const adminUrl = process.env.DATABASE_URL;
const AUTH = "Bearer sk-lemru-test";
const ORIGIN = "https://lemru.example";

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

const scriptedGateway = (
  answers: Record<string, GatewayKeyAnswer>,
  calls: Call[],
  content?: Response,
): GatewayClient =>
  fakeGatewayClient({
    listProviderKeys: async () => [],
    asKey: async (_authorization, method, path, body) => {
      calls.push({ method, path, body });
      const answer = answers[`${method} ${path}`];
      if (!answer) {
        throw new Error(`no scripted answer for ${method} ${path}`);
      }
      return answer;
    },
    asKeyRaw: async (_authorization, path) => {
      calls.push({ method: "GET", path });
      return content ?? new Response("", { status: 404 });
    },
  });

describe("the video create's shape (OpenRouter's)", () => {
  it("takes OpenRouter's fields, and refuses what is not offered by name", () => {
    expect(
      createVideoSchema.safeParse({
        model: "openai/sora-2",
        prompt: "a cat",
        duration: 8,
        resolution: "720p",
        aspect_ratio: "9:16",
      }).success,
    ).toBe(true);
    for (const wrong of [
      { model: "sora-2", prompt: "a cat" },
      { model: "openai/sora-2" },
      { model: "openai/sora-2", prompt: "a cat", previous_job_id: "v1" },
      { model: "openai/sora-2", prompt: "a cat", callback_url: "https://x" },
      { model: "openai/sora-2", prompt: "a cat", mystery: true },
    ]) {
      expect(createVideoSchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe.skipIf(!adminUrl)("videos (C8)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let videos: typeof import("../videos");
  let seq = 0;

  const organization = async (requireZeroRetention = false) => {
    const id = `org_video_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, workspace_id)
      values (${`key_${id}`}, ${id}, 'u', 'k', ${`vk_${id}`}, ${`sk-${id}`}, ${`hash_${id}`},
              (select id from workspace where organization_id = ${id} and is_default))`;
    if (requireZeroRetention) {
      await sql`insert into organization_data_policy (organization_id, require_zero_retention, forbid_training, version, applied_version, updated_by)
        values (${id}, true, false, 1, 1, 'u')`;
    }
    return { id: `key_${id}`, organizationId: id, virtualKeyId: `vk_${id}` };
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    videos = await import("../videos");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("names a size from a resolution and an aspect ratio, as the engine bands it", () => {
    const base = { model: "openai/sora-2", prompt: "a cat" };
    expect(
      videos.sizeOf({ ...base, resolution: "720p", aspect_ratio: "16:9" }),
    ).toBe("1280x720");
    expect(
      videos.sizeOf({ ...base, resolution: "720p", aspect_ratio: "9:16" }),
    ).toBe("720x1280");
    expect(videos.sizeOf({ ...base, resolution: "1080p" })).toBe("1920x1080");
    expect(
      videos.sizeOf({ ...base, size: "1024x1792", resolution: "720p" }),
    ).toBe("1024x1792");
    expect(videos.sizeOf(base)).toBeUndefined();
  });

  it("asks the gateway with the caller's key, in the engine's fields, and answers 202 with our id and polling URL", async () => {
    const key = await organization();
    const calls: Call[] = [];
    const image = "data:image/png;base64,aGVsbG8=";
    const answer = await videos.createVideo(
      key,
      AUTH,
      {
        model: "openai/sora-2",
        prompt: "a cat",
        duration: 8,
        resolution: "720p",
        aspect_ratio: "16:9",
        frame_images: [
          {
            type: "image_url",
            image_url: { url: image },
            frame_type: "first_frame",
          },
        ],
      },
      ORIGIN,
      scriptedGateway(
        {
          "POST /v1/videos": {
            status: 200,
            body: { id: "video_up_1:openai", status: "queued" },
            requestId: "req_v1",
          },
        },
        calls,
      ),
    );
    expect(answer).toMatchObject({
      ok: true,
      status: 202,
      body: { status: "pending" },
    });
    const body = answer.ok
      ? (answer.body as { id: string; polling_url: string })
      : { id: "", polling_url: "" };
    expect(body.id).toMatch(/^video-/);
    expect(body.polling_url).toBe(`${ORIGIN}/api/v1/videos/${body.id}`);
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/v1/videos",
      body: {
        model: "openai/sora-2",
        prompt: "a cat",
        seconds: "8",
        size: "1280x720",
        input_reference: image,
      },
    });
  });

  it("refuses an image by URL, and a zero-retention organization, before the gateway", async () => {
    const calls: Call[] = [];
    const key = await organization();
    expect(
      await videos.createVideo(
        key,
        AUTH,
        {
          model: "openai/sora-2",
          prompt: "a cat",
          input_references: [
            { image_url: { url: "https://example.com/a.png" } },
          ],
        },
        ORIGIN,
        scriptedGateway({}, calls),
      ),
    ).toMatchObject({ ok: false, status: 400 });
    const strict = await organization(true);
    expect(
      await videos.createVideo(
        strict,
        AUTH,
        { model: "openai/sora-2", prompt: "a cat" },
        ORIGIN,
        scriptedGateway({}, calls),
      ),
    ).toMatchObject({
      ok: false,
      status: 403,
      metadata: { reason: "retention_not_allowed" },
    });
    expect(calls).toEqual([]);
  });

  it("passes the gateway's refusal on in the error contract", async () => {
    const key = await organization();
    const answer = await videos.createVideo(
      key,
      AUTH,
      { model: "openai/sora-2", prompt: "a cat", size: "1792x1024" },
      ORIGIN,
      scriptedGateway(
        {
          "POST /v1/videos": {
            status: 400,
            body: {
              error: {
                code: 400,
                message:
                  "size must be one of 720x1280, 1280x720 for this model.",
                metadata: {
                  limit_source: "credits",
                  reason: "cost_cannot_be_bounded",
                  remedy_hint: "x",
                },
              },
            },
            requestId: "r",
          },
        },
        [],
      ),
    );
    expect(answer).toMatchObject({
      ok: false,
      status: 400,
      message: expect.stringContaining("size must be one of"),
    });
  });

  it("polls a video in OpenRouter's words, with the ledger's cost once made, for the key that asked", async () => {
    const key = await organization();
    const created = await videos.createVideo(
      key,
      AUTH,
      { model: "openai/sora-2", prompt: "a cat" },
      ORIGIN,
      scriptedGateway(
        {
          "POST /v1/videos": {
            status: 200,
            body: { id: "video_up_2:openai", status: "queued" },
            requestId: "req_v2",
          },
        },
        [],
      ),
    );
    const id = created.ok ? (created.body as { id: string }).id : "";
    const running = scriptedGateway(
      {
        "GET /v1/videos/video_up_2%3Aopenai": {
          status: 200,
          body: {
            id: "video_up_2:openai",
            status: "in_progress",
            progress: 40,
          },
          requestId: "x",
        },
      },
      [],
    );
    expect(await videos.getVideo(key, AUTH, id, ORIGIN, running)).toEqual({
      ok: true,
      status: 200,
      body: {
        id,
        generation_id: "gen-req_v2",
        status: "in_progress",
        polling_url: `${ORIGIN}/api/v1/videos/${id}`,
        unsigned_urls: [],
        expires_at: null,
        progress: 40,
        error: null,
      },
    });
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, reference, metadata,
        cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`le_${id}`}, ${key.organizationId}, -1500000, 'usage', 'video:openai:video_up_2:openai', 'req_v2',
              ${sql.json({ request_type: "video_generation" })}, 400000, 3750000, 0, 3750000)`;
    const made = scriptedGateway(
      {
        "GET /v1/videos/video_up_2%3Aopenai": {
          status: 200,
          body: {
            id: "video_up_2:openai",
            status: "completed",
            expires_at: 99,
          },
          requestId: "x",
        },
      },
      [],
    );
    expect(await videos.getVideo(key, AUTH, id, ORIGIN, made)).toMatchObject({
      ok: true,
      body: {
        status: "completed",
        unsigned_urls: [`${ORIGIN}/api/v1/videos/${id}/content?index=0`],
        expires_at: 99,
        usage: { cost: 1.5, is_byok: false },
      },
    });
    // another key of the organization does not see it, as the gateway binds a video to its key
    const other = { ...key, id: "key_other", virtualKeyId: "vk_other" };
    expect(await videos.getVideo(other, AUTH, id, ORIGIN, made)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("passes the video's bytes on, from the gateway's answer", async () => {
    const key = await organization();
    const created = await videos.createVideo(
      key,
      AUTH,
      { model: "openai/sora-2", prompt: "a cat" },
      ORIGIN,
      scriptedGateway(
        {
          "POST /v1/videos": {
            status: 200,
            body: { id: "video_up_3:openai", status: "queued" },
            requestId: "req_v3",
          },
        },
        [],
      ),
    );
    const id = created.ok ? (created.body as { id: string }).id : "";
    const calls: Call[] = [];
    const upstream = new Response("MP4-bytes", {
      headers: { "content-type": "video/mp4" },
    });
    const response = await videos.videoContent(
      key,
      AUTH,
      id,
      scriptedGateway({}, calls, upstream),
    );
    expect(await response?.text()).toBe("MP4-bytes");
    expect(calls[0]?.path).toBe("/v1/videos/video_up_3%3Aopenai/content");
    expect(
      await videos.videoContent(
        { ...key, virtualKeyId: "vk_other" },
        AUTH,
        id,
        scriptedGateway({}, []),
      ),
    ).toBeNull();
  });
});
