import { getGateway } from "@workspace/gateway-client/server";

import { viaGateway } from "./via-gateway";

import type {
  GatewayClient,
  GatewayProviderLimits,
} from "@workspace/gateway-client/server";

/**
 * What each provider says about our account's limits with it, and the
 * refusals each key met (ADR 0023): read from the gateway on every call, since
 * it changes with every request. Live figures, not a record: the gateway keeps
 * them in memory for its window.
 */
export const listProviderLimits = async (
  gateway: GatewayClient = getGateway(),
): Promise<GatewayProviderLimits> =>
  viaGateway(() => gateway.listProviderLimits());
