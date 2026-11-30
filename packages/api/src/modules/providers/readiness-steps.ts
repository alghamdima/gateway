/**
 * What a provider still needs before its models can be served (ADR 0021):
 * the order an operator works in, each step answered from what is already
 * recorded. Pure: `readiness.ts` gathers the facts, this file judges them.
 */

/** The steps, in the order they are done. */
export const READINESS_STEPS = [
  "key",
  "terms",
  "models",
  "prices",
  "published",
  "profile",
] as const;
export type ReadinessStepId = (typeof READINESS_STEPS)[number];

/** The steps a provider cannot serve without. The profile only changes how it looks. */
const NEEDED_TO_SERVE: ReadonlySet<ReadinessStepId> = new Set<ReadinessStepId>([
  "key",
  "terms",
  "models",
  "prices",
  "published",
]);

export interface ProviderFacts {
  /** The provider's keys as the gateway holds them. */
  keys: { isEnabled: boolean; status: string }[];
  /** How many of those keys have data terms recorded. */
  keysWithTerms: number;
  /** Models the provider lists that the gateway's datasheet has no row for. */
  undefinedModels: number;
  /** Models of this provider with a price in force. */
  pricedModels: number;
  /** Published catalog models this provider serves. */
  publishedModels: number;
  /** Of those, the ones with no price in force. */
  publishedUnpriced: number;
  /** Whether its catalog profile has a logo. */
  hasLogo: boolean;
}

export interface ReadinessStep {
  id: ReadinessStepId;
  isDone: boolean;
  /** What the step counts, where a number says more than done or not. */
  count: number;
  /** Out of how many, where the step is a share of something. */
  total: number | null;
}

export interface ProviderReadiness {
  steps: ReadinessStep[];
  /** Every step it cannot serve without is done. */
  isReady: boolean;
  /** The first step not done, of those it cannot serve without. */
  next: ReadinessStepId | null;
}

const WORKING = "success";

export const readinessOf = (facts: ProviderFacts): ProviderReadiness => {
  const working = facts.keys.filter(
    (key) => key.isEnabled && key.status === WORKING,
  ).length;
  const steps: ReadinessStep[] = [
    // a key the gateway tried and the provider accepted
    {
      id: "key",
      isDone: working > 0,
      count: working,
      total: facts.keys.length,
    },
    // a key without data terms counts as the worst case in every data policy
    {
      id: "terms",
      isDone:
        facts.keys.length > 0 && facts.keysWithTerms === facts.keys.length,
      count: facts.keysWithTerms,
      total: facts.keys.length,
    },
    // a model the datasheet does not know is refused as unpriced
    {
      id: "models",
      isDone: facts.undefinedModels === 0,
      count: facts.undefinedModels,
      total: null,
    },
    {
      id: "prices",
      isDone: facts.pricedModels > 0 && facts.publishedUnpriced === 0,
      count: facts.pricedModels,
      total: null,
    },
    {
      id: "published",
      isDone: facts.publishedModels > 0,
      count: facts.publishedModels,
      total: null,
    },
    { id: "profile", isDone: facts.hasLogo, count: 0, total: null },
  ];
  const missing = steps.filter(
    (step) => NEEDED_TO_SERVE.has(step.id) && !step.isDone,
  );
  return {
    steps,
    isReady: missing.length === 0,
    next: missing[0]?.id ?? null,
  };
};
