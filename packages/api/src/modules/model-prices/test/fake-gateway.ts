import { GatewayError } from "@workspace/gateway-client/server";
import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type {
  GatewayClient,
  GatewayDatasheetEntry,
  GatewayModel,
  GatewayPricingOverride,
  PricingOverrideInput,
} from "@workspace/gateway-client/server";

/**
 * A gateway that holds pricing overrides in memory the way the real one
 * stores them (only numeric patch fields survive), with a model catalog and
 * datasheet rows the test sets. Every write is recorded.
 */
export interface FakeGateway {
  client: GatewayClient;
  overrides: Map<string, GatewayPricingOverride>;
  calls: string[];
  models: GatewayModel[];
  datasheet: GatewayDatasheetEntry[];
  /** Makes the next pricing-override write fail with this status. */
  failNext: (status: number) => void;
}

/** Across every fake of a test file: the push states in its database outlive one fake, and an id must not name two overrides. */
let next = 0;

export const fakeGateway = (): FakeGateway => {
  const overrides = new Map<string, GatewayPricingOverride>();
  const calls: string[] = [];
  let failure: number | undefined;
  const state: FakeGateway = {
    overrides,
    calls,
    models: [],
    datasheet: [],
    failNext: (status) => {
      failure = status;
    },
    client: fakeGatewayClient({
      createTeam: async () => ({ id: "team" }),
      deleteTeam: async () => {},
      moveVirtualKeyToTeam: async () => {},
      listModels: async () => state.models,
      // the every-minute job asks which providers are left; none here, so none is taken off the catalog
      listProviders: async () => [],
      // the public model list names every key to learn which serve each model; this gateway holds none
      listProviderKeys: async () => [],
      listPricingOverrides: async () => [...overrides.values()],
      createPricingOverride: async (input) => {
        calls.push(`create ${input.name}`);
        throwIfFailing();
        const override = stored(`po_${++next}`, input);
        overrides.set(override.id, override);
        return override;
      },
      updatePricingOverride: async (id, input) => {
        calls.push(`update ${id} ${input.name}`);
        throwIfFailing();
        if (!overrides.has(id)) {
          throw new GatewayError(
            `gateway PUT override ${id} answered 404`,
            404,
          );
        }
        const override = stored(id, input);
        overrides.set(id, override);
        return override;
      },
      deletePricingOverride: async (id) => {
        calls.push(`delete ${id}`);
        overrides.delete(id);
      },
      listDatasheetEntries: async (provider) =>
        state.datasheet.filter((entry) => entry.provider === provider),
    }),
  };

  const throwIfFailing = () => {
    if (failure !== undefined) {
      const status = failure;
      failure = undefined;
      throw new GatewayError(`gateway answered ${status}`, status);
    }
  };

  return state;
};

/** What the gateway keeps of a write: its own JSON round trip of the patch. */
const stored = (
  id: string,
  input: PricingOverrideInput,
): GatewayPricingOverride => ({
  id,
  name: input.name,
  scopeKind: input.scope.kind,
  providerId: input.scope.kind === "provider" ? input.scope.provider : null,
  providerKeyId:
    input.scope.kind === "provider_key" ? input.scope.providerKeyId : null,
  matchType: "exact",
  pattern: input.model,
  requestTypes: [...input.requestTypes],
  patch: { ...input.patch },
});
