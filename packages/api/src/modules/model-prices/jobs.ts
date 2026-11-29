import { syncDraftsFromGateway } from "../catalog/models";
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
 * (docs/platform/plans/catalog-foundation.md).
 */
export const runModelPricesJob = () =>
  withGateway(async (gateway) => {
    const prices = await syncModelPrices(gateway);
    const drafts = await syncDraftsFromGateway(await gateway.listModels());
    return { ...prices, drafts };
  });

/** /api/internal/model-price-suggestions: compare the datasheet with our prices. Daily. */
export const runModelPriceSuggestionsJob = () =>
  withGateway((gateway) => syncSuggestions(gateway));
