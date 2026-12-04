import { getGateway } from "@workspace/gateway-client/server";

import { releaseCatalogProvider } from "../catalog/models";
import { markProvidersChanged } from "../data-policy/pending";
import { assertKeyConfig, configOfKind, keyForAudit } from "./key-config";
import { getKindOfProvider, getProviderKinds } from "./kinds";
import { removeProviderModelDefinitions } from "./model-definitions";
import { removeProviderTerms } from "./terms";
import { viaGateway } from "./via-gateway";

import type {
  CreateProviderAccountInput,
  CreateProviderKeyInput,
  UpdateProviderKeyInput,
} from "../../schema";
import type {
  GatewayClient,
  GatewayProviderKeyDetails,
} from "@workspace/gateway-client/server";

/**
 * Providers and their keys, managed by staff (docs/platform/PLAN.md, "Gateway
 * UI removal"). The gateway owns them: it stores the secret, checks the name
 * and the address, and masks the key when it shows it. This module passes the
 * change on and keeps our data terms in step. No secret is stored or logged
 * on our side.
 */

/** Every provider with its keys; each key shows the blocks its kind describes. */
export const listProviderAccounts = async (
  gateway: GatewayClient = getGateway(),
) => {
  const [providers, kinds] = await Promise.all([
    viaGateway(() => gateway.listProviders()),
    getProviderKinds(gateway),
  ]);
  return providers.map((provider) => {
    const kind = kinds.providers.find(
      (candidate) =>
        candidate.name === (provider.baseProvider ?? provider.name),
    );
    return {
      ...provider,
      keys: provider.keys.map((key) => ({
        ...key,
        config: configOfKind(key.config, kind),
      })),
    };
  });
};

export const createProviderAccount = async (
  input: CreateProviderAccountInput,
  gateway: GatewayClient = getGateway(),
) => {
  await viaGateway(() => gateway.createProvider(input));
  await markProvidersChanged();
};

/** What went with a deleted provider, for the audit log. */
export interface DeletedProvider {
  keys: string[];
  modelDefinitions: string[];
  /** What it left in the catalog: endpoints taken off, drafts removed, records hidden. */
  catalog: { endpoints: number; removed: number; hidden: number };
}

/**
 * Deletes a provider and what belongs to it. The gateway deletes its keys
 * with it; this removes what the gateway would keep or cannot know: the
 * provider's model definitions (first, while the provider is still there),
 * the data terms of its keys (which marks every data policy to be pushed
 * again), and its models in the catalog (releaseCatalogProvider). Its prices, its profile and its past requests stay: a provider's own
 * price cannot be ended (ADR 0018 ends only a key's price), so a provider
 * added again under the same name is served at them, and until then the price
 * check lists them as not in the catalog.
 */
export const deleteProviderAccount = async (
  name: string,
  staffId: string,
  gateway: GatewayClient = getGateway(),
): Promise<DeletedProvider> => {
  const modelDefinitions = await removeProviderModelDefinitions(name, gateway);
  const keys = await viaGateway(async () => {
    const provider = (await gateway.listProviders()).find(
      (candidate) => candidate.name === name,
    );
    await gateway.deleteProvider(name);
    return provider?.keys ?? [];
  });
  await markProvidersChanged();
  for (const key of keys) {
    await removeProviderTerms(key.id, staffId);
  }
  // its models leave the catalog: drafts go, a published model with no provider left is hidden
  const catalog = await releaseCatalogProvider(name, staffId);
  return { keys: keys.map((key) => key.name), modelDefinitions, catalog };
};

/**
 * A key as it was before a change and as it is after, for the audit log: what
 * the gateway shows of it, its secrets blanked.
 */
export interface ProviderKeyChange {
  key: GatewayProviderKeyDetails;
  audit: { before: unknown; after: unknown };
}

/**
 * The gateway saves the key and at once lists the provider's models with it:
 * the key that comes back says whether that worked (`status`) and, if not,
 * what the provider answered (`statusMessage`).
 */
export const createProviderKey = async (
  provider: string,
  input: CreateProviderKeyInput,
  gateway: GatewayClient = getGateway(),
): Promise<ProviderKeyChange> => {
  const kind = await getKindOfProvider(provider, gateway);
  assertKeyConfig(kind, input.config);
  const created = await viaGateway(() =>
    gateway.createProviderKey(provider, input),
  );
  await markProvidersChanged();
  const key = { ...created, config: configOfKind(created.config, kind) };
  return { key, audit: { before: null, after: keyForAudit(key, kind) } };
};

/**
 * Only what is named changes. A block in `config` replaces that block, so the
 * form sends its secrets back as they were read: the gateway keeps a secret
 * whose mask comes back unchanged.
 */
export const updateProviderKey = async (
  provider: string,
  keyId: string,
  input: UpdateProviderKeyInput,
  gateway: GatewayClient = getGateway(),
): Promise<ProviderKeyChange> => {
  const kind = await getKindOfProvider(provider, gateway);
  assertKeyConfig(kind, input.config);
  const before = await viaGateway(() =>
    gateway.getProviderKey(provider, keyId),
  );
  const updated = await viaGateway(() =>
    gateway.updateProviderKey(provider, keyId, input),
  );
  const key = { ...updated, config: configOfKind(updated.config, kind) };
  return {
    key,
    audit: {
      before: keyForAudit(
        before && { ...before, config: configOfKind(before.config, kind) },
        kind,
      ),
      after: keyForAudit(key, kind),
    },
  };
};

export const deleteProviderKey = async (
  provider: string,
  keyId: string,
  staffId: string,
  gateway: GatewayClient = getGateway(),
) => {
  await viaGateway(() => gateway.deleteProviderKey(provider, keyId));
  await markProvidersChanged();
  await removeProviderTerms(keyId, staffId);
};

export const refreshProviderModels = async (
  provider: string,
  gateway: GatewayClient = getGateway(),
) => viaGateway(() => gateway.refreshProviderModels(provider));

/** The price list the gateway charges from, read again now. */
export const syncProviderPrices = async (
  gateway: GatewayClient = getGateway(),
) => viaGateway(() => gateway.syncPrices());
