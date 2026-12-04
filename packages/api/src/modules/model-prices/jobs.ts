import { logger } from "@workspace/shared/logger";

import { unmarkModelsNoLongerFree } from "../catalog/free";
import {
  releaseRemovedProviders,
  syncDraftsFromGateway,
  syncFactsFromGateway,
  syncModalitiesFromGateway,
} from "../catalog/models";
import { tellStaffPriceChanges } from "../notifications/staff-alerts";
import { withGateway } from "./gateway";
import { importFromGateway } from "./import";
import { SYSTEM_AUTHOR } from "./prices";
import { syncModelPrices } from "./push";
import { applyProviderChanges, syncSuggestions } from "./suggestions";

import type { fetchSecondSource } from "./second-source";

/**
 * The scheduled jobs of the model price table (ADR 0018), called from
 * /api/internal with the cron secret.
 */

/**
 * /api/internal/model-prices, every minute: give each offered model that has no price the one the
 * gateway charges today (written as the system's; owner, 2026-12-02), push what is due, check the gateway, mend drift;
 * then give each model the gateway newly lists a draft record for staff to publish
 * (docs/platform/plans/catalog-foundation.md), keep what the providers say about each model, and take off the catalog any provider the
 * gateway no longer has.
 */
export const runModelPricesJob = () =>
  withGateway(async (gateway) => {
    const listed = await gateway.listModels();
    // a price list that cannot be read must not stop the push and the repair below
    const imported = await importFromGateway({
      gateway,
      listed,
      staffId: SYSTEM_AUTHOR,
    }).catch((error: unknown) => {
      logger.error(error, "model-prices: new models were not priced");
      return { imported: 0 };
    });
    const prices = await syncModelPrices(gateway);
    const drafts = await syncDraftsFromGateway(listed);
    // modalities follow what the providers say, unless staff set them (owner, 2026-11-29)
    const modalities = await syncModalitiesFromGateway(listed);
    // names and descriptions follow the providers too, unless staff wrote them (owner, 2026-12-02)
    const facts = await syncFactsFromGateway(listed);
    const released = await releaseRemovedProviders(
      (await gateway.listProviders()).map((provider) => provider.name),
    );
    return {
      ...prices,
      imported: imported.imported,
      drafts,
      modalities,
      facts,
      released,
    };
  });

/**
 * /api/internal/model-price-suggestions: compare the datasheet with our prices, apply what the
 * providers changed and the second source (models.dev) confirms, and tell staff in one message (ADR 0018, amendment 2026-12-02), and take the free
 * mark off any model its provider charges for now (SPEC C3). Daily, after the datasheet's sync.
 */
export const runModelPriceSuggestionsJob = ({
  origin,
  secondSource,
}: {
  origin: string;
  /** Tests pass their own; the job reads models.dev. */
  secondSource?: typeof fetchSecondSource;
}) =>
  withGateway(async (gateway) => {
    const suggestions = await syncSuggestions(gateway);
    const lines = await applyProviderChanges(gateway, undefined, secondSource);
    const emailed =
      lines.length > 0 ? await tellStaffPriceChanges({ origin, lines }) : 0;
    const free = await unmarkModelsNoLongerFree(gateway);
    return {
      ...suggestions,
      told: lines.length,
      emailed,
      freeUnmarked: free.unmarked,
    };
  });
