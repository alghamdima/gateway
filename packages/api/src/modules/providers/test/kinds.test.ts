import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

// The module beside the gateway client reads the environment on import. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

/** A gateway that describes one provider, counting how often it is asked. */
const gatewayAnswering = () => {
  let reads = 0;
  const client = fakeGatewayClient({
    listProviderKinds: async () => {
      reads += 1;
      return {
        providers: [
          {
            name: "cloudflare",
            isCustomBase: false,
            isKeyValueOptional: true,
            secretFields: ["value"],
            keySchema: {
              type: "object",
              properties: {
                cloudflare_key_config: {
                  type: "object",
                  properties: {
                    account_id: {
                      type: "string",
                      description:
                        "Cloudflare account ID (can use env. prefix)",
                    },
                  },
                },
              },
            },
          },
        ],
        customRequestTypes: [],
        maxCustomNameLength: 50,
        modelModes: [],
      };
    },
  });
  return { client, reads: () => reads };
};

describe.skipIf(!adminUrl)("the provider kinds", () => {
  let kindsModule: typeof import("../kinds");

  beforeAll(async () => {
    kindsModule = await import("../kinds");
  });
  beforeEach(() => kindsModule.forgetProviderKinds());

  it("does not tell staff a value can be a reference", async () => {
    const { client } = gatewayAnswering();
    const kinds = await kindsModule.getProviderKinds(client);
    expect(
      kinds.providers[0]?.keySchema.properties?.cloudflare_key_config
        ?.properties?.account_id?.description,
    ).toBe("Cloudflare account ID");
  });

  it("asks the gateway once a minute, not on every read", async () => {
    const { client, reads } = gatewayAnswering();
    await kindsModule.getProviderKinds(client, 1000);
    await kindsModule.getProviderKinds(client, 30_000);
    expect(reads()).toBe(1);
    await kindsModule.getProviderKinds(client, 62_000);
    expect(reads()).toBe(2);
  });
});
