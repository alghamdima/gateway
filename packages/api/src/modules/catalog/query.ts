import type { CatalogListTab, CatalogQuery, CatalogSort } from "../../schema";
import type { CatalogList } from "./list";

/**
 * Searching, filtering and sorting the catalog list (SPEC CAT-01, CAT-02,
 * CAT-03, CAT-05, CAT-06), on the server so every rule is tested and the page
 * works without scripts. Pure: no database.
 */

type Model = CatalogList["models"][number];

/** Every filter but the tab: the tabs' counts follow these (CAT-05). */
const matches = (
  model: Model,
  query: CatalogQuery,
  pins: ReadonlySet<string>,
) => {
  const q = query.q?.toLowerCase();
  return (
    (!q ||
      model.id.toLowerCase().includes(q) ||
      model.name.toLowerCase().includes(q) ||
      model.author.toLowerCase().includes(q) ||
      model.providers.some((p) => p.toLowerCase().includes(q))) &&
    (!query.input || model.inputModalities.includes(query.input)) &&
    (!query.provider || model.providers.includes(query.provider)) &&
    (!query.author || model.author === query.author) &&
    (query.minContext === undefined ||
      (model.contextLength ?? 0) >= query.minContext) &&
    (query.maxPrice === undefined ||
      (model.pricing.inputSar !== null &&
        model.pricing.inputSar <= query.maxPrice)) &&
    (query.maxOutputPrice === undefined ||
      (model.pricing.outputSar !== null &&
        model.pricing.outputSar <= query.maxOutputPrice)) &&
    (!query.region || model.endpoints.some((e) => e.region === query.region)) &&
    (!query.zeroRetention ||
      model.endpoints.some((e) => e.retentionDays === 0)) &&
    (!query.noTraining ||
      model.endpoints.some((e) => e.trainsOnData === false)) &&
    (!query.free || model.isFree) &&
    (!query.pinned || pins.has(model.id))
  );
};

/**
 * The tab a model is under: a speech, transcription or video model under its own kind only, any
 * other by what it puts out. No model is a decisions or a rerank model yet.
 */
const isUnder = (model: Model, tab: CatalogListTab) =>
  model.media ? tab === model.media.kind : model.outputModalities.includes(tab);

/** A sort's key, or null for a model with no value: those always come last. */
const keyFor = (model: Model, sort: CatalogSort): number | null => {
  switch (sort) {
    case "newest":
      return model.created === null ? null : -model.created;
    case "price-asc":
      return model.pricing.inputSar;
    case "price-desc":
      return model.pricing.inputSar === null ? null : -model.pricing.inputSar;
    case "context-asc":
      return model.contextLength;
    case "context-desc":
      return model.contextLength === null ? null : -model.contextLength;
    case "latency":
      return model.latencyMs;
    case "throughput":
      return model.throughput === null ? null : -model.throughput;
  }
};

/**
 * The models a query shows, in its order, and how many each tab would show.
 * Each sort is stable (equal keys keep id order) and puts models with no
 * value last (CAT-03).
 */
export const queryCatalog = (
  list: CatalogList,
  query: CatalogQuery,
  pins: readonly string[] = [],
) => {
  const pinned = new Set(pins);
  const filtered = list.models.filter((m) => matches(m, query, pinned));
  const counts = {
    all: filtered.length,
    byOutput: Object.fromEntries(
      list.outputs.map(({ output }) => [
        output,
        filtered.filter((m) => isUnder(m, output)).length,
      ]),
    ) as Record<CatalogListTab, number>,
  };
  const sort = query.sort ?? "newest";
  const shown = filtered
    .filter((m) => !query.output || isUnder(m, query.output))
    .map((model) => ({ model, key: keyFor(model, sort) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) {
        return a.key === b.key
          ? a.model.id.localeCompare(b.model.id)
          : a.key === null
            ? 1
            : -1;
      }
      return a.key - b.key || a.model.id.localeCompare(b.model.id);
    })
    .map(({ model }) => model);
  return { models: shown, counts };
};
