import { describe, expect, it } from "vitest";

import { CATALOG_LIST_TABS, catalogQuerySchema } from "../../../schema";
import { queryCatalog } from "../query";

import type { CatalogList } from "../list";

// The catalog list's search, filters, sorts, tab counts and pins (SPEC CAT-01,
// CAT-02, CAT-03, CAT-05, CAT-06): one test per rule, on a hand-made list.

type Model = CatalogList["models"][number];

const model = (id: string, fields: Partial<Model> = {}): Model => ({
  id,
  name: id.split("/")[1] ?? id,
  description: "",
  author: id.split("/")[0] ?? "",
  providers: [id.split("/")[0] ?? ""],
  inputModalities: ["text"],
  outputModalities: ["text"],
  contextLength: null,
  created: null,
  releasedOn: null,
  pricing: {
    inputSar: null,
    outputSar: null,
    cacheReadSar: null,
    inputUsd: null,
    outputUsd: null,
    cacheReadUsd: null,
  },
  latencyMs: null,
  throughput: null,
  weeklyTokens: null,
  endpoints: [],
  isFree: false,
  media: null,
  ...fields,
});

const priced = (inputSar: number) => ({
  inputSar,
  outputSar: inputSar * 4,
  cacheReadSar: null,
  inputUsd: inputSar / 3.75,
  outputUsd: null,
  cacheReadUsd: null,
});

const list: CatalogList = {
  outputs: CATALOG_LIST_TABS.map((output) => ({ output, isEnabled: true })),
  isTrafficPublic: false,
  models: [
    model("openai/gpt-big", {
      name: "GPT Big",
      contextLength: 1_000_000,
      created: 300,
      pricing: priced(10),
      latencyMs: 900,
      throughput: 40,
      inputModalities: ["text", "image"],
      endpoints: [{ region: "us", retentionDays: 30, trainsOnData: false }],
    }),
    model("openai/gpt-small", {
      name: "GPT Small",
      contextLength: 128_000,
      created: 200,
      pricing: priced(1),
      latencyMs: 300,
      throughput: 120,
      endpoints: [{ region: "eu", retentionDays: 0, trainsOnData: true }],
    }),
    model("acme/painter", {
      name: "Painter",
      providers: ["acme", "openai"],
      outputModalities: ["image"],
      contextLength: 8_000,
      created: 100,
      pricing: priced(5),
    }),
    // nothing known: last in every sort
    model("zeta/blank"),
  ],
};

const run = (query: Record<string, string> = {}, pins: string[] = []) =>
  queryCatalog(list, catalogQuerySchema.parse(query), pins).models.map(
    (m) => m.id,
  );

describe("the catalog list's query", () => {
  it("searches the display name, the author and the providers", () => {
    expect(run({ q: "big" })).toEqual(["openai/gpt-big"]);
    expect(run({ q: "acme" })).toEqual(["acme/painter"]);
    // Painter is also served by openai
    expect(run({ q: "openai" }).sort()).toEqual([
      "acme/painter",
      "openai/gpt-big",
      "openai/gpt-small",
    ]);
    expect(run({ q: "nothing" })).toEqual([]);
  });

  it("filters by input type, provider, author, least context and highest price", () => {
    expect(run({ input: "image" })).toEqual(["openai/gpt-big"]);
    expect(run({ provider: "acme" })).toEqual(["acme/painter"]);
    expect(run({ author: "openai" }).sort()).toEqual([
      "openai/gpt-big",
      "openai/gpt-small",
    ]);
    expect(run({ minContext: "100000" })).toEqual([
      "openai/gpt-big",
      "openai/gpt-small",
    ]);
    // a model with no price never passes a price ceiling
    expect(run({ maxPrice: "5" })).toEqual([
      "openai/gpt-small",
      "acme/painter",
    ]);
    expect(run({ maxOutputPrice: "4" })).toEqual(["openai/gpt-small"]);
  });

  it("filters by the data terms of at least one endpoint: region, zero retention, no training", () => {
    expect(run({ region: "eu" })).toEqual(["openai/gpt-small"]);
    expect(run({ zeroRetention: "true" })).toEqual(["openai/gpt-small"]);
    expect(run({ noTraining: "true" })).toEqual(["openai/gpt-big"]);
    expect(run({ zeroRetention: "true", noTraining: "true" })).toEqual([]);
  });

  it("shows only free models when asked (CAT-14)", () => {
    const withFree: CatalogList = {
      ...list,
      models: [...list.models, model("acme/gift", { isFree: true })],
    };
    expect(
      queryCatalog(
        withFree,
        catalogQuerySchema.parse({ free: "true" }),
      ).models.map((m) => m.id),
    ).toEqual(["acme/gift"]);
  });

  it("shows only pinned models when asked, and none when nothing is pinned", () => {
    expect(run({ pinned: "true" }, ["acme/painter"])).toEqual(["acme/painter"]);
    expect(run({ pinned: "true" })).toEqual([]);
  });

  it("sorts each way, stably, with models that have no value last", () => {
    expect(run()).toEqual([
      "openai/gpt-big",
      "openai/gpt-small",
      "acme/painter",
      "zeta/blank",
    ]);
    expect(run({ sort: "price-asc" })).toEqual([
      "openai/gpt-small",
      "acme/painter",
      "openai/gpt-big",
      "zeta/blank",
    ]);
    expect(run({ sort: "price-desc" })).toEqual([
      "openai/gpt-big",
      "acme/painter",
      "openai/gpt-small",
      "zeta/blank",
    ]);
    expect(run({ sort: "context-asc" })).toEqual([
      "acme/painter",
      "openai/gpt-small",
      "openai/gpt-big",
      "zeta/blank",
    ]);
    expect(run({ sort: "context-desc" })).toEqual([
      "openai/gpt-big",
      "openai/gpt-small",
      "acme/painter",
      "zeta/blank",
    ]);
    // no figures for the last two: by id among themselves
    expect(run({ sort: "latency" })).toEqual([
      "openai/gpt-small",
      "openai/gpt-big",
      "acme/painter",
      "zeta/blank",
    ]);
    expect(run({ sort: "throughput" })).toEqual([
      "openai/gpt-small",
      "openai/gpt-big",
      "acme/painter",
      "zeta/blank",
    ]);
  });

  it("counts each tab with the search and filters applied, and narrows to the tab chosen", () => {
    const all = queryCatalog(list, catalogQuerySchema.parse({}));
    expect(all.counts).toMatchObject({
      all: 4,
      byOutput: { text: 3, image: 1, audio: 0 },
    });
    const filtered = queryCatalog(
      list,
      catalogQuerySchema.parse({ q: "openai" }),
    );
    expect(filtered.counts.byOutput).toMatchObject({ text: 2, image: 1 });
    expect(run({ output: "image" })).toEqual(["acme/painter"]);
  });

  it("puts a speech, transcription or video model under its own tab only, as OpenRouter's tabs", () => {
    const withMedia: CatalogList = {
      ...list,
      models: [
        ...list.models,
        model("openai/tts", {
          outputModalities: ["audio"],
          media: { kind: "speech", rates: [] },
        }),
        // its output is text, but it is not a text model
        model("openai/stt", {
          inputModalities: ["audio"],
          media: { kind: "transcription", rates: [] },
        }),
        model("gemini/omni", {
          outputModalities: ["video"],
          media: { kind: "video", rates: [] },
        }),
      ],
    };
    const ids = (output: string) =>
      queryCatalog(withMedia, catalogQuerySchema.parse({ output })).models.map(
        (m) => m.id,
      );
    expect(
      queryCatalog(withMedia, catalogQuerySchema.parse({})).counts,
    ).toMatchObject({
      all: 7,
      // a tab with no model yet still counts, at 0
      byOutput: {
        text: 3,
        speech: 1,
        transcription: 1,
        video: 1,
        audio: 0,
        decisions: 0,
        rerank: 0,
      },
    });
    expect(ids("speech")).toEqual(["openai/tts"]);
    expect(ids("transcription")).toEqual(["openai/stt"]);
    expect(ids("video")).toEqual(["gemini/omni"]);
    expect(ids("text")).not.toContain("openai/stt");
    expect(ids("audio")).toEqual([]);
  });

  it("refuses a sort, a type or a region it does not know", () => {
    for (const query of [
      { sort: "random" },
      { output: "smell" },
      { region: "moon" },
    ]) {
      expect(catalogQuerySchema.safeParse(query).success).toBe(false);
    }
  });
});
