import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type {
  CreateVirtualKeyInput,
  GatewayModel,
  GatewayProviderKey,
  UpdateVirtualKeyInput,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

// ids stay unique across tests, like a real gateway's
let next = 0;

/**
 * An in-memory gateway that records every call and can be told to fail, for
 * the keys tests that run against real Postgres.
 */
export const fakeGateway = () => {
  const state = {
    customers: new Set<string>(),
    /** team id -> the customer it belongs to (a workspace's team, SPEC B2) */
    teams: new Map<string, string>(),
    deletedTeams: [] as string[],
    keys: new Map<string, CreateVirtualKeyInput & { isActive: boolean }>(),
    updates: [] as [string, UpdateVirtualKeyInput][],
    /** The provider keys the gateway holds. */
    providerKeys: [] as GatewayProviderKey[],
    /** The models the gateway lists. */
    models: [] as GatewayModel[],
    /** Every write of what a key may reach, in order. */
    access: [] as [string, VirtualKeyAccess][],
    /** When set, writing what a key may reach fails, as a gateway that is down. */
    failAccess: false,
    /** Each write of what a key may reach first waits for the next of these, when there is one. */
    accessGates: [] as Promise<void>[],
    /** When set, making a key waits for it before the gateway has the key. */
    createKeyGate: undefined as Promise<void> | undefined,
    deletedKeys: [] as string[],
    deletedCustomers: [] as string[],
    failCreateKey: false,
    /** When set, updating a key fails, as a gateway that is down. */
    failUpdateKey: false,
    /** When set, every new key gets this value (to force a duplicate). */
    fixedValue: undefined as string | undefined,
    /** When set, createCustomer waits until this many calls are waiting. */
    customerBarrier: 0,
  };
  let waiting: (() => void)[] = [];
  const client = fakeGatewayClient({
    listProviderKeys: async () => state.providerKeys,
    listModels: async () => state.models,
    setVirtualKeyAccess: async (id, access) => {
      if (state.failAccess) {
        const { GatewayError } =
          await import("@workspace/gateway-client/server");
        throw new GatewayError("gateway down");
      }
      await state.accessGates.shift();
      state.access.push([id, access]);
    },
    createProvider: async ({ name }) => {
      state.providerKeys.push({
        id: `k_${name}`,
        name,
        provider: name,
        isEnabled: true,
      });
    },
    createCustomer: async () => {
      if (state.customerBarrier > 0) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          if (waiting.length >= state.customerBarrier) {
            waiting.forEach((release) => release());
            waiting = [];
          }
        });
      }
      const id = `cust_${++next}`;
      state.customers.add(id);
      return { id };
    },
    createTeam: async (_name, customerId) => {
      const id = `team_${++next}`;
      state.teams.set(id, customerId);
      return { id };
    },
    deleteTeam: async (id) => {
      state.teams.delete(id);
      state.deletedTeams.push(id);
    },
    moveVirtualKeyToTeam: async (id, teamId) => {
      const key = state.keys.get(id);
      if (!key) {
        const { GatewayError } =
          await import("@workspace/gateway-client/server");
        throw new GatewayError("virtual key not found", 404);
      }
      key.teamId = teamId;
    },
    deleteCustomer: async (id) => {
      state.customers.delete(id);
      state.deletedCustomers.push(id);
    },
    createVirtualKey: async (input) => {
      if (state.failCreateKey) {
        throw new Error("gateway down");
      }
      await state.createKeyGate;
      // like the real gateway: virtual key names are unique across all customers
      if ([...state.keys.values()].some((key) => key.name === input.name)) {
        const { GatewayError } =
          await import("@workspace/gateway-client/server");
        throw new GatewayError(
          "A virtual key with this name already exists",
          409,
        );
      }
      const id = `vk_${++next}`;
      state.keys.set(id, { ...input, isActive: true });
      return { id, value: state.fixedValue ?? `sk-bf-${id}-${"x".repeat(30)}` };
    },
    updateVirtualKey: async (id, input) => {
      if (state.failUpdateKey) {
        const { GatewayError } =
          await import("@workspace/gateway-client/server");
        throw new GatewayError("gateway down");
      }
      state.updates.push([id, input]);
      const key = state.keys.get(id);
      if (key && input.isActive !== undefined) {
        key.isActive = input.isActive;
      }
      // like the real gateway: an expiry must be in the future
      if (key && input.expiresAt !== undefined) {
        if (input.expiresAt.getTime() <= Date.now()) {
          const { GatewayError } =
            await import("@workspace/gateway-client/server");
          throw new GatewayError("expires_at must be a future timestamp", 400);
        }
        key.expiresAt = input.expiresAt;
      }
    },
    deleteVirtualKey: async (id) => {
      state.keys.delete(id);
      state.deletedKeys.push(id);
    },
  });
  return { state, client };
};
