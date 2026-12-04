import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type { TestDatabase } from "@workspace/db/testing";
import type { GatewayModel } from "@workspace/gateway-client/server";
import type postgres from "postgres";

// What a model still needs before it can be offered (docs/platform/plans/automatic-catalog.md,
// step 5), and that the public lists agree: a published model that needs nothing is on its list,
// one that needs something is on none. Real Postgres; skips without it.
const adminUrl = process.env.DATABASE_URL;

describe.skipIf(!adminUrl)("what a model needs before it is offered", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let catalog: typeof import("../models");
  let offer: typeof import("../offer");
  let lists: {
    general: typeof import("../../v1/models");
    audio: typeof import("../../v1/audio-models");
    video: typeof import("../../v1/video-models");
  };
  const listed: GatewayModel[] = [];
  const gateway = fakeGatewayClient({
    listProviderKeys: async () => [],
    listModels: async () => listed,
  });
  // each read is past the lists' caches
  let at = Date.now();
  let seq = 0;

  /** A published model with one endpoint, listed by the gateway unless told otherwise. */
  const add = async (
    provider: string,
    output: string[],
    options: { input?: string[]; isListed?: boolean; maxOutput?: number } = {},
  ) => {
    const name = `m-${++seq}`;
    const id = `${provider}/${name}`;
    await sql`insert into catalog_model (id, name, status, input_modalities, output_modalities)
      values (${id}, ${name}, 'published', ${options.input ?? ["text"]}, ${output})`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values (${id}, ${provider}, ${name})`;
    if (options.isListed !== false) {
      listed.push({ name, provider, max_output_tokens: options.maxOutput });
    }
    return id;
  };

  const price = async (
    id: string,
    input: string | null,
    output: string | null,
    rates: Record<string, string> = {},
  ) => {
    const [provider = "", model = ""] = id.split("/");
    // each version after the one before it: the latest is in force
    const from = new Date(Date.now() - 1_000_000 + ++seq * 1000);
    await sql`insert into model_price (provider, model, effective_from, created_at, input_usd, output_usd, other_rates, source, created_by)
      values (${provider}, ${model}, ${from}, ${from}, ${input}, ${output}, ${sql.json(rates)}, 'manual', 'staff')`;
  };

  const needs = async (id: string) => {
    const model = await catalog.getCatalogModel(id);
    return (await offer.whatModelsNeed(gateway))(model, model.endpoints);
  };

  /** Whether the model is on its public list: the general, speech, transcription or video one. */
  const isOffered = async (id: string) => {
    at += 120_000;
    const [general, audio, video] = await Promise.all([
      lists.general.listPublicModels(gateway, at),
      lists.audio.listAudioModels(gateway, at),
      lists.video.listVideoModels(gateway, at),
    ]);
    return [
      ...general.data,
      ...audio.speech,
      ...audio.transcription,
      ...video,
    ].some((model) => model.id === id);
  };

  /** What the model needs, and whether it is on its public list: only when it needs nothing. */
  const stateOf = async (id: string) => ({
    needs: await needs(id),
    isOffered: await isOffered(id),
  });

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    catalog = await import("../models");
    offer = await import("../offer");
    lists = {
      general: await import("../../v1/models"),
      audio: await import("../../v1/audio-models"),
      video: await import("../../v1/video-models"),
    };
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("a text model needs a provider, the gateway to list it, and a price", async () => {
    const id = await add("openai", ["text"]);
    expect(await stateOf(id)).toEqual({ needs: ["price"], isOffered: false });
    // a prompt price alone cannot be charged
    await price(id, "0.000001", null);
    expect(await stateOf(id)).toEqual({ needs: ["price"], isOffered: false });
    await price(id, "0.000001", "0.000002");
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });

    const unlisted = await add("openai", ["text"], { isListed: false });
    await price(unlisted, "0.000001", "0.000002");
    expect(await stateOf(unlisted)).toEqual({
      needs: ["not_served"],
      isOffered: false,
    });

    await sql`delete from catalog_model_endpoint where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({
      needs: ["endpoint"],
      isOffered: false,
    });
  });

  it("a model the gateway marks deprecated is still served, so it is offered", async () => {
    // the engine appends its datasheet's deprecated models to what it serves ("still callable",
    // framework/modelcatalog/models.go) and the credits plugin serves every published pair
    const id = await add("openai", ["text"]);
    await price(id, "0.000001", "0.000002");
    const served = listed.find((model) => `openai/${model.name}` === id);
    if (served) served.is_deprecated = true;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
  });

  it("the catalog list names what each model needs, the gateway read once", async () => {
    const offered = await add("openai", ["text"]);
    await price(offered, "0.000001", "0.000002");
    const unlisted = await add("openai", ["text"], { isListed: false });
    await price(unlisted, "0.000001", "0.000002");
    const needs = await offer.whatModelsNeed(gateway);
    const models = await catalog.listCatalogModels("published");
    const missing = (id: string) => {
      const model = models.find((model) => model.id === id);
      return model && needs(model, model.endpoints);
    };
    expect(missing(offered)).toEqual([]);
    expect(missing(unlisted)).toEqual(["not_served"]);
  });

  it("a model priced 0 needs staff's free mark, with free models switched on", async () => {
    const id = await add("openai", ["text"]);
    await price(id, "0", "0");
    expect(await stateOf(id)).toEqual({
      needs: ["zero_price"],
      isOffered: false,
    });
    await sql`update catalog_model set is_free = true where id = ${id}`;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
    await sql`update catalog_settings set is_free_models_enabled = false`;
    expect(await stateOf(id)).toEqual({
      needs: ["zero_price"],
      isOffered: false,
    });
    await sql`update catalog_settings set is_free_models_enabled = true`;
  });

  it("an image model priced by tokens needs the most tokens of one image", async () => {
    const id = await add("openai", ["image"]);
    await price(id, "0.000005", null, {
      output_cost_per_image_token: "0.00004",
    });
    expect(await stateOf(id)).toEqual({
      needs: ["image_tokens"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set image_output_tokens_max = 6240 where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
    // priced per image: held at its own price, with no figure
    const flat = await add("openai", ["image"]);
    await price(flat, null, null, { output_cost_per_image: "0.04" });
    expect(await stateOf(flat)).toEqual({ needs: [], isOffered: true });
  });

  it("a speech model priced by its output needs its most output, from staff or the price list", async () => {
    const id = await add("openai", ["audio"]);
    expect(await stateOf(id)).toEqual({ needs: ["price"], isOffered: false });
    await price(id, "0.0000006", null, {
      output_cost_per_audio_token: "0.000012",
    });
    expect(await stateOf(id)).toEqual({
      needs: ["speech_output"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set speech_output_tokens_per_1k_chars = 2000 where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
    // the model's own most output bounds it too
    const bounded = await add("openai", ["audio"], { maxOutput: 16_384 });
    await price(bounded, null, null, {
      output_cost_per_audio_token: "0.000009",
    });
    expect(await stateOf(bounded)).toEqual({ needs: [], isOffered: true });
    // priced per character: nothing to set
    const byCharacter = await add("openai", ["audio"]);
    await price(byCharacter, null, null, {
      input_cost_per_character: "0.000015",
    });
    expect(await stateOf(byCharacter)).toEqual({ needs: [], isOffered: true });
  });

  it("a transcription model priced by tokens needs both of its figures", async () => {
    const id = await add("openai", ["text"], { input: ["audio"] });
    await price(id, "0.0000025", "0.00001", {
      input_cost_per_second: "0.0001",
      input_cost_per_audio_token: "0.000006",
    });
    expect(await stateOf(id)).toEqual({
      needs: ["transcription_tokens"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set transcription_audio_tokens_per_minute = 600 where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({
      needs: ["transcription_tokens"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set transcription_output_tokens_per_minute = 300 where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
    // priced by the second alone: nothing to set
    const bySecond = await add("openai", ["text"], { input: ["audio"] });
    await price(bySecond, null, null, { input_cost_per_second: "0.000075" });
    expect(await stateOf(bySecond)).toEqual({ needs: [], isOffered: true });
  });

  it("a video model needs its durations and sizes, a rate per second, and a provider whose videos are served", async () => {
    // priced by tokens, as Gemini Omni: its chat price does not list it anywhere
    const id = await add("gemini", ["text", "video"]);
    await price(id, "0.0000015", "0.000009", {
      output_cost_per_video_token: "0.0000175",
    });
    expect(await stateOf(id)).toEqual({
      needs: ["video_options", "video_second_rate"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set video_durations = ${[5, 8]} where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({
      needs: ["video_options", "video_second_rate"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set video_sizes = ${["1280x720"]} where model_id = ${id}`;
    expect(await stateOf(id)).toEqual({
      needs: ["video_second_rate"],
      isOffered: false,
    });
    await price(id, "0.0000015", "0.000009", {
      output_cost_per_video_token: "0.0000175",
      output_cost_per_video_per_second_720p: "0.10136",
    });
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });

    const elsewhere = await add("runway", ["video"]);
    await price(elsewhere, null, null, {
      output_cost_per_video_per_second: "0.1",
    });
    expect(await stateOf(elsewhere)).toEqual({
      needs: ["video_provider", "video_options"],
      isOffered: false,
    });
  });

  it("a model served by several providers needs nothing once one of them needs nothing", async () => {
    const id = await add("openai", ["image"]);
    await price(id, "0.000005", null, {
      output_cost_per_image_token: "0.00004",
    });
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values (${id}, 'azure', 'unpriced')`;
    listed.push({ name: "unpriced", provider: "azure" });
    expect(await stateOf(id)).toEqual({
      needs: ["price", "image_tokens"],
      isOffered: false,
    });
    await sql`update catalog_model_endpoint set image_output_tokens_max = 6240 where model_id = ${id} and provider = 'openai'`;
    expect(await stateOf(id)).toEqual({ needs: [], isOffered: true });
  });
});
