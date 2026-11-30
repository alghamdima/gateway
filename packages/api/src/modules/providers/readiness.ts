import { and, eq } from "@workspace/db";
import { catalogModel, catalogModelEndpoint } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  getGateway,
  hasDatasheetFacts,
} from "@workspace/gateway-client/server";

import { getVersionsInForce } from "../model-prices/prices";
import { readProviderProfiles } from "./profile";
import { readinessOf } from "./readiness-steps";
import { getProviderCatalog } from "./terms";
import { viaGateway } from "./via-gateway";

import type { ProviderReadiness } from "./readiness-steps";
import type {
  GatewayClient,
  GatewayModel,
} from "@workspace/gateway-client/server";

/**
 * Gathers, for every provider the gateway holds, the facts its readiness is
 * judged from (ADR 0021): its keys and their check, their data terms, its
 * models and the datasheet, its prices, its published models, its profile.
 */

export interface ProviderWithReadiness extends ProviderReadiness {
  provider: string;
}

const pairOf = (provider: string, model: string) =>
  `${provider}/${model.toLowerCase()}`;

/** Models the provider lists that have no datasheet row; the datasheet is asked only when one is in doubt. */
const countUndefinedModels = async (
  provider: string,
  listed: GatewayModel[],
  gateway: GatewayClient,
) => {
  const inDoubt = listed.filter((model) => !hasDatasheetFacts(model));
  if (inDoubt.length === 0) {
    return 0;
  }
  const rows = new Set(
    (await gateway.listDatasheetEntries(provider)).map((row) =>
      row.model.toLowerCase(),
    ),
  );
  return inDoubt.filter((model) => !rows.has(model.name.toLowerCase())).length;
};

export const listProviderReadiness = async (
  gateway: GatewayClient = getGateway(),
  now = new Date(),
): Promise<ProviderWithReadiness[]> => {
  const [providers, models, terms, prices, published, profiles] =
    await Promise.all([
      viaGateway(() => gateway.listProviders()),
      viaGateway(() => gateway.listModels()),
      getProviderCatalog(gateway),
      getVersionsInForce(now),
      db
        .select({
          provider: catalogModelEndpoint.provider,
          model: catalogModelEndpoint.providerModel,
        })
        .from(catalogModelEndpoint)
        .innerJoin(
          catalogModel,
          and(
            eq(catalogModel.id, catalogModelEndpoint.modelId),
            eq(catalogModel.status, "published"),
          ),
        ),
      readProviderProfiles(),
    ]);
  // a price for the whole provider, not one key's negotiated price
  const priced = new Set(
    prices
      .filter((version) => version.providerKeyId === null)
      .map((version) => pairOf(version.provider, version.model)),
  );

  return Promise.all(
    providers.map(async ({ name, keys }) => {
      const served = published.filter((row) => row.provider === name);
      const facts = {
        keys,
        keysWithTerms: terms.filter(
          (entry) =>
            entry.provider === name &&
            entry.isInGateway &&
            entry.terms !== null,
        ).length,
        undefinedModels: await viaGateway(() =>
          countUndefinedModels(
            name,
            models.filter((model) => model.provider === name),
            gateway,
          ),
        ),
        pricedModels: [...priced].filter((pair) => pair.startsWith(`${name}/`))
          .length,
        publishedModels: served.length,
        publishedUnpriced: served.filter(
          (row) => !priced.has(pairOf(row.provider, row.model)),
        ).length,
        hasLogo: profiles.some(
          (profile) => profile.id === name && profile.logoHash !== null,
        ),
      };
      return { provider: name, ...readinessOf(facts) };
    }),
  );
};
