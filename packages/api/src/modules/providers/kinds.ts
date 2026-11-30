import { getGateway } from "@workspace/gateway-client/server";

import { withoutReferenceHints } from "./key-config";
import { viaGateway } from "./via-gateway";

import type {
  GatewayClient,
  GatewayProviderKind,
  GatewayProviderKinds,
} from "@workspace/gateway-client/server";

/**
 * What each provider needs from a key (ADR 0021). The gateway says it: this
 * file holds no list of providers and no field of any of them: it reads the
 * gateway's answer and finds the kind a provider's keys follow.
 */

/** The gateway's answer changes only when the gateway is deployed. */
const KINDS_TTL_MS = 60_000;

let cached: { kinds: GatewayProviderKinds; readAt: number } | undefined;

export const getProviderKinds = async (
  gateway: GatewayClient = getGateway(),
  now: number = Date.now(),
): Promise<GatewayProviderKinds> => {
  if (cached && now - cached.readAt < KINDS_TTL_MS) {
    return cached.kinds;
  }
  const answer = await viaGateway(() => gateway.listProviderKinds());
  const kinds = {
    ...answer,
    providers: answer.providers.map((kind) => ({
      ...kind,
      keySchema: withoutReferenceHints(kind.keySchema),
    })),
  };
  cached = { kinds, readAt: now };
  return kinds;
};

/** For tests: the next read asks the gateway again. */
export const forgetProviderKinds = () => {
  cached = undefined;
};

/**
 * The kind a provider's keys follow: its own, or for a provider of our own the
 * kind of the provider it is built on. Undefined when the gateway has no such
 * provider.
 */
export const getKindOfProvider = async (
  provider: string,
  gateway: GatewayClient = getGateway(),
): Promise<GatewayProviderKind | undefined> => {
  const [kinds, base] = await Promise.all([
    getProviderKinds(gateway),
    viaGateway(() => gateway.getProviderBase(provider)),
  ]);
  return kinds.providers.find((kind) => kind.name === base);
};
