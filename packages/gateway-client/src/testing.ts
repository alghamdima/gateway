import type { GatewayClient } from "./client";

/**
 * A gateway client for tests (ADR 0021): a test supplies the calls it expects,
 * and any other call fails by name. One fake for every test, so a change to
 * the client's surface touches this file's callers only where they use it.
 */
export const fakeGatewayClient = (
  supplied: Partial<GatewayClient> = {},
): GatewayClient =>
  // eslint-disable-next-line no-restricted-syntax -- a Proxy is the point: unknown calls must fail by name
  new Proxy(supplied, {
    get: (target, name) => {
      if (typeof name !== "string" || name === "then") {
        return undefined;
      }
      const call: unknown = Reflect.get(target, name);
      if (call !== undefined) {
        return call;
      }
      return () => {
        throw new Error(
          `The fake gateway was not given "${name}": supply it in this test.`,
        );
      };
    },
  }) as GatewayClient;
