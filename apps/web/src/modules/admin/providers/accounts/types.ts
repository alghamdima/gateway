import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

/** What the gateway says each provider needs from a key (ADR 0021). */
export type ProviderKinds = InferResponseType<
  typeof api.admin.providers.kinds.$get
>;
export type ProviderKind = ProviderKinds["providers"][number];

export type ProviderAccount = InferResponseType<
  typeof api.admin.providers.accounts.$get
>[number];
export type ProviderKey = ProviderAccount["keys"][number];

/** One model of a provider, with where it stands with the gateway's datasheet. */
export type ProviderModel = InferResponseType<
  (typeof api.admin.providers.accounts)[":provider"]["models"]["$get"]
>[number];

/** The kind a provider's keys follow: its own, or the one it is built on. */
export const kindOfAccount = (
  kinds: ProviderKinds | undefined,
  account: Pick<ProviderAccount, "name" | "baseProvider">,
) =>
  kinds?.providers.find(
    (kind) => kind.name === (account.baseProvider ?? account.name),
  );
