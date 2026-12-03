import type {
  ProviderAccess,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

/**
 * What an access policy allows (docs/platform/plans/governance-and-broadcast.md,
 * stage 1): catalog model ids and the gateway's provider names. A null list
 * restricts nothing, and so does an empty one, which is never stored.
 */
export interface AccessLists {
  models: string[] | null;
  providers: string[] | null;
}

/** The policies that can apply to one key. */
export interface KeyPolicies {
  /** The default of the key's workspace. */
  workspace: AccessLists | null;
  /** The policy of the member who made the key, in the key's workspace. */
  creator: AccessLists | null;
  /** False for a key nobody made, or whose maker left the organization: their policy no longer applies. */
  hasCreator: boolean;
  /** The key's own. */
  own: AccessLists | null;
}

/** One way a catalog model is served: a provider's model, as the gateway names it. */
export interface CatalogEndpoint {
  modelId: string;
  provider: string;
  providerModel: string;
}

const NOTHING_RESTRICTED: AccessLists = { models: null, providers: null };

/** What every list that restricts has in common. Null: none restricts. Empty: they share nothing. */
const intersect = (lists: (string[] | null | undefined)[]) => {
  const [first, ...rest] = lists.filter(
    (list): list is string[] => !!list && list.length > 0,
  );
  return first === undefined
    ? null
    : first.filter((value) => rest.every((list) => list.includes(value)));
};

/**
 * The rule: the lists that apply to a key are its workspace default's, its
 * maker's and its own, and the stricter always wins, so they intersect. A
 * missing policy restricts nothing. In the result an empty list allows
 * nothing: the policies that apply share no model, or no provider.
 */
export const listsFor = (key: KeyPolicies | undefined): AccessLists => {
  if (!key) {
    return NOTHING_RESTRICTED;
  }
  const applying = [
    key.workspace,
    key.hasCreator ? key.creator : null,
    key.own,
  ];
  return {
    models: intersect(applying.map((policy) => policy?.models)),
    providers: intersect(applying.map((policy) => policy?.providers)),
  };
};

/** Whether the lists allow a catalog model as one provider serves it. */
export const allows = (lists: AccessLists, provider: string, modelId: string) =>
  (lists.providers === null || lists.providers.includes(provider)) &&
  (lists.models === null || lists.models.includes(modelId));

/**
 * What a key may reach in the gateway: what the organization's data policy
 * allows (`base`, from data-policy/eligibility.ts), narrowed by the key's
 * access policies. Nothing restricting leaves `base` as it is. Otherwise each
 * provider `base` reaches is kept in one of three ways: as it is; for the
 * allowed models it serves only, under the names the gateway matches a request
 * by; or, when the lists leave nothing of it, as a provider nothing new may
 * start on (`isExcluded` when the provider itself is not allowed, an empty
 * `models` when none of its models is). The gateway refuses those two with
 * the guardrail's own answer and still lets the key read back what it made
 * there before. A provider `base` does not reach is never added, so the data
 * policy's own refusals stay its own. The gateway rejects a list that repeats
 * a name in another case, so the first spelling is kept.
 */
export const accessForKey = (
  base: VirtualKeyAccess,
  key: KeyPolicies | undefined,
  catalog: {
    /** Every provider the gateway has: what an open data policy reaches. */
    providers: string[];
    endpoints: CatalogEndpoint[];
  },
): VirtualKeyAccess => {
  const lists = listsFor(key);
  if (lists.models === null && lists.providers === null) {
    return base;
  }
  const reach: ProviderAccess[] = base.allowAll
    ? catalog.providers.map((provider) => ({ provider, keyIds: ["*"] }))
    : base.providers;
  return {
    allowAll: false,
    providers: reach.map((entry): ProviderAccess => {
      if (
        lists.providers !== null &&
        !lists.providers.includes(entry.provider)
      ) {
        return { ...entry, isExcluded: true };
      }
      if (lists.models === null) {
        return entry;
      }
      const models = new Map<string, string>();
      for (const endpoint of catalog.endpoints) {
        const name = endpoint.providerModel.toLowerCase();
        if (
          // the gateway reads these two forms as patterns, not names
          name !== "*" &&
          !name.startsWith("regex:") &&
          endpoint.provider === entry.provider &&
          lists.models.includes(endpoint.modelId) &&
          !models.has(name)
        ) {
          models.set(name, endpoint.providerModel);
        }
      }
      return { ...entry, models: [...models.values()] };
    }),
  };
};
