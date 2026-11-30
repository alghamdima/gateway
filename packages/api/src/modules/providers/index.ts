/**
 * The providers module (ADR 0021): everything we say and do about an upstream
 * provider. Its accounts and keys in the engine, each key's data terms, and
 * its profile and logo as the catalog shows them. Other modules read it from
 * here, never from its files.
 */
export {
  createProviderAccount,
  createProviderKey,
  deleteProviderAccount,
  deleteProviderKey,
  listProviderAccounts,
  refreshProviderModels,
  syncProviderPrices,
  updateProviderKey,
} from "./accounts";
export { getKindOfProvider, getProviderKinds } from "./kinds";
export { listProviderLimits } from "./limits";
export { logoTypeOf } from "./logo";
export {
  defineProviderModel,
  listProviderModels,
  removeProviderModelDefinition,
} from "./model-definitions";
export {
  blankProviderProfile,
  getProviderLogo,
  getProviderProfile,
  listProviderProfiles,
  providerLogoUrl,
  readProviderProfiles,
  removeProviderLogo,
  saveProviderProfile,
  setProviderLogo,
} from "./profile";
export { listProviderReadiness } from "./readiness";
export { READINESS_STEPS, readinessOf } from "./readiness-steps";
export {
  getProviderCatalog,
  guarantees,
  removeProviderTerms,
  setProviderTerms,
} from "./terms";

export type { ProviderModel } from "./model-definitions";
export type { ProviderProfileFields, ProviderProfileRow } from "./profile";
export type { ProviderCatalogEntry } from "./terms";
