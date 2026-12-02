import * as z from "zod";

import { floatToDecimal, usdPerMillion } from "./rates";

import type { Rates } from "./rates";

/**
 * The second source of prices (docs/platform/adr/0018-model-price-table.md,
 * amendment 2026-12-02): models.dev, a price database kept by other people
 * than the gateway's datasheet. A provider's change is applied by itself only
 * when it agrees; otherwise it waits for staff.
 *
 * Compared: input and output, which it must carry, and cache read and cache
 * write when it carries them. Not compared, because it does not carry them:
 * the 1-hour cache write, flex, priority and batch rates, per-image and every
 * other unit. Those ride with a confirmed change.
 */

const SOURCE_URL = "https://models.dev/api.json";
const TIMEOUT_MS = 15_000;

/** Our provider names that models.dev files under another id; any other is looked up as it is. */
const PROVIDER_IDS: Record<string, string> = { gemini: "google" };

const rate = z.number().nonnegative().optional();
const costSchema = z.object({
  input: rate,
  output: rate,
  cache_read: rate,
  cache_write: rate,
});
const schema = z.record(
  z.string(),
  z.object({
    models: z.record(
      z.string(),
      // a model with no cost, or one we cannot read, is a model it does not price
      z.object({ cost: costSchema.optional().catch(undefined) }),
    ),
  }),
);

/** What models.dev charges for a model, in USD per million tokens, as it sends it. */
export interface SecondSourceCost {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type SecondSource = (
  provider: string,
  model: string,
) => SecondSourceCost | undefined;

/** Reads models.dev once; throws when it cannot be read or is not the shape we know. */
export const fetchSecondSource = async (): Promise<SecondSource> => {
  const response = await fetch(SOURCE_URL, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`models.dev answered ${response.status}`);
  }
  const costs = new Map<string, SecondSourceCost>();
  for (const [provider, { models }] of Object.entries(
    schema.parse(await response.json()),
  )) {
    for (const [model, { cost }] of Object.entries(models)) {
      if (cost) {
        costs.set(`${provider}/${model.toLowerCase()}`, {
          input: cost.input,
          output: cost.output,
          cacheRead: cost.cache_read,
          cacheWrite: cost.cache_write,
        });
      }
    }
  }
  return (provider, model) =>
    costs.get(`${PROVIDER_IDS[provider] ?? provider}/${model.toLowerCase()}`);
};

const COMPARED = [
  { word: "input", column: "inputUsd", key: "input", isRequired: true },
  { word: "output", column: "outputUsd", key: "output", isRequired: true },
  { word: "cache read", column: "cacheReadUsd", key: "cacheRead" },
  { word: "cache write", column: "cacheWriteUsd", key: "cacheWrite" },
] as const;

/**
 * Each rate the second source does not confirm, as "<rate> <ours> against its
 * <theirs>" in USD per million tokens. Both sides are compared as exact
 * decimal strings, never as floats: ours is the stored decimal times a
 * million (`usdPerMillion`), theirs the shortest decimal that reads back as
 * the number sent (`floatToDecimal`). Input and output must be there; a cache
 * rate is compared only when the second source carries it, and one it carries
 * that the proposal lacks is a disagreement.
 */
export const disagreements = (
  proposed: Rates,
  cost: SecondSourceCost,
): string[] =>
  COMPARED.flatMap((rate) => {
    const [ours, theirs] = [proposed[rate.column], cost[rate.key]];
    if (theirs === undefined && !("isRequired" in rate)) {
      return [];
    }
    const [a, b] = [
      ours ? usdPerMillion(ours) : "none",
      theirs === undefined ? "none" : floatToDecimal(theirs),
    ];
    return a === b && theirs !== undefined
      ? []
      : [`${rate.word} ${a} against its ${b}`];
  });

/** Whether the second source carries input and output and agrees on every rate it carries. */
export const confirms = (proposed: Rates, cost: SecondSourceCost): boolean =>
  disagreements(proposed, cost).length === 0;
