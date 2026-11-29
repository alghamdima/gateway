import { and, eq } from "@workspace/db";
import {
  catalogModel,
  catalogModelChange,
  catalogModelEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import type {
  GatewayClient,
  GatewayDatasheetEntry,
} from "@workspace/gateway-client/server";

/**
 * Free models are the providers' own (owner, 2026-11-29, as OpenRouter's
 * `:free` variants): staff may mark a model free only when its provider
 * charges nothing for it, in the gateway's datasheet as the provider lists it
 * (`upstream`), so the platform never pays for a free request. When a
 * provider starts charging, the daily price job takes the mark off.
 */

const costsNothing = (upstream: Record<string, unknown> | null | undefined) => {
  if (!upstream) return false;
  const costs = Object.entries(upstream).filter(
    ([field, value]) => /cost|price/.test(field) && typeof value === "number",
  );
  return (
    typeof upstream.input_cost_per_token === "number" &&
    typeof upstream.output_cost_per_token === "number" &&
    costs.every(([, value]) => value === 0)
  );
};

/** A row that lists a cost above zero for anything. */
const chargesSomething = (
  upstream: Record<string, unknown> | null | undefined,
) =>
  !!upstream &&
  Object.entries(upstream).some(
    ([field, value]) =>
      /cost|price/.test(field) && typeof value === "number" && value > 0,
  );

/** Each provider's datasheet rows, read once per provider. */
const datasheetReader = (gateway: GatewayClient) => {
  const byProvider = new Map<string, Promise<GatewayDatasheetEntry[]>>();
  return (provider: string) => {
    let rows = byProvider.get(provider);
    if (!rows) {
      rows = gateway.listDatasheetEntries(provider);
      byProvider.set(provider, rows);
    }
    return rows;
  };
};

/**
 * What the providers that serve the model list it at: "free" when every one
 * lists it at no cost, "charged" when one lists a cost, "unknown" when one has
 * no row for it (a datasheet not synced yet, a model not listed).
 */
const providerPriceOf = async (
  modelId: string,
  read: (provider: string) => Promise<GatewayDatasheetEntry[]>,
): Promise<"free" | "charged" | "unknown"> => {
  const endpoints = await db
    .select({
      provider: catalogModelEndpoint.provider,
      providerModel: catalogModelEndpoint.providerModel,
    })
    .from(catalogModelEndpoint)
    .where(eq(catalogModelEndpoint.modelId, modelId));
  if (endpoints.length === 0) return "unknown";
  let isKnown = true;
  for (const endpoint of endpoints) {
    const rows = await read(endpoint.provider);
    const row = rows.find(
      (entry) =>
        entry.model.toLowerCase() === endpoint.providerModel.toLowerCase() &&
        (entry.mode === "chat" ||
          entry.mode === "responses" ||
          entry.mode === "completion" ||
          entry.mode === "embedding"),
    );
    if (chargesSomething(row?.upstream)) return "charged";
    if (!costsNothing(row?.upstream)) isKnown = false;
  }
  return isKnown ? "free" : "unknown";
};

/** Whether every provider that serves the model lists it at no cost (a mark is given only then). */
export const isFreeAtProvider = async (
  modelId: string,
  gateway: GatewayClient,
  read = datasheetReader(gateway),
) => (await providerPriceOf(modelId, read)) === "free";

/**
 * Takes the free mark off every model whose provider now charges for it,
 * recorded as the catalog sync's change. Run daily after the gateway's own
 * datasheet sync (/api/internal/model-price-suggestions).
 */
export const unmarkModelsNoLongerFree = async (gateway: GatewayClient) => {
  const marked = await db
    .select({ id: catalogModel.id })
    .from(catalogModel)
    .where(eq(catalogModel.isFree, true));
  const read = datasheetReader(gateway);
  const unmarked: string[] = [];
  for (const { id } of marked) {
    // only a listed cost takes the mark off: a row missing for a while is not a price
    if ((await providerPriceOf(id, read)) !== "charged") continue;
    await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(catalogModel)
        .set({ isFree: false, updatedAt: new Date(), updatedBy: null })
        .where(and(eq(catalogModel.id, id), eq(catalogModel.isFree, true)))
        .returning({ id: catalogModel.id });
      if (changed) {
        await tx.insert(catalogModelChange).values({
          modelId: id,
          before: { isFree: true },
          after: { isFree: false, reason: "the provider charges for it now" },
          changedBy: null,
        });
        unmarked.push(id);
      }
    });
  }
  if (unmarked.length) {
    logger.warn(
      "free mark taken off: the provider charges for these models now",
      { unmarked },
    );
  }
  return { unmarked };
};
