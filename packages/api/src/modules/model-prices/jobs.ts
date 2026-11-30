import { unmarkModelsNoLongerFree } from "../catalog/free";
import {
  releaseRemovedProviders,
  syncDraftsFromGateway,
  syncModalitiesFromGateway,
} from "../catalog/models";
import { withGateway } from "./gateway";
import { syncModelPrices } from "./push";
import { syncSuggestions } from "./suggestions";

/**
 * The scheduled jobs of the model price table (ADR 0018), called from
 * /api/internal with the cron secret.
 */

/**
 * /api/internal/model-prices, every minute: push what is due, check the gateway, mend drift;
 * then give each model the gateway newly lists a draft record for staff to publish
 * (docs/platform/plans/catalog-foundation.md), and take off the catalog any provider the
 * gateway no longer has.
 */
export const runModelPricesJob = () =>
  withGateway(async (gateway) => {
    const prices = await syncModelPrices(gateway);
    const listed = await gateway.listModels();
    const drafts = await syncDraftsFromGateway(listed);
    // modalities follow what the providers say, unless staff set them (owner, 2026-11-29)
    const modalities = await syncModalitiesFromGateway(listed);
    const released = await releaseRemovedProviders(
      (await gateway.listProviders()).map((provider) => provider.name),
    );
    return { ...prices, drafts, modalities, released };
  });

/**
 * /api/internal/model-price-suggestions: compare the datasheet with our prices, and take the free
 * mark off any model its provider charges for now (SPEC C3). Daily, after the datasheet's sync.
 */
export const runModelPriceSuggestionsJob = () =>
  withGateway(async (gateway) => {
    const suggestions = await syncSuggestions(gateway);
    const free = await unmarkModelsNoLongerFree(gateway);
    return { ...suggestions, freeUnmarked: free.unmarked };
  });
