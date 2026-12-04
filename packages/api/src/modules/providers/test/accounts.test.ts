import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type { TestDatabase } from "@workspace/db/testing";
import type {
  GatewayDatasheetEntry,
  GatewayProvider,
  GatewayProviderKinds,
} from "@workspace/gateway-client/server";
import type postgres from "postgres";

// Needs real Postgres: deleting a key removes its terms. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const KEY = {
  name: "main",
  maskedValue: "sk-l****cret",
  models: ["*"],
  weight: 1,
  isEnabled: true,
  status: "success",
  statusMessage: "",
  config: {},
};

/** A gateway holding the given providers, recording what it is asked to do. */
const fakeGateway = (
  providers: GatewayProvider[],
  fail?: { status?: number; body?: string },
  /** The provider's rows in the gateway's datasheet. */
  datasheet: GatewayDatasheetEntry[] = [],
) => {
  const calls: unknown[][] = [];
  const act = async (...call: unknown[]) => {
    calls.push(call);
    if (fail) {
      // loaded here: a static import would open the database before the test points it at its own
      const { GatewayError } = await import("@workspace/gateway-client/server");
      throw new GatewayError(
        `gateway answered ${fail.status}: ${fail.body ?? ""}`,
        fail.status,
      );
    }
  };
  const client = fakeGatewayClient({
    // what a key needs: read without a trace in `calls`, as the kinds are background
    listProviderKinds: async () => KINDS,
    getProviderBase: async (name) =>
      providers.find((provider) => provider.name === name)?.baseProvider ??
      name,
    getProviderKey: async (_provider, keyId) =>
      providers
        .flatMap((provider) => provider.keys)
        .find((key) => key.id === keyId),
    listDatasheetEntries: async () => datasheet,
    deleteDatasheetOverride: async (id) => act("deleteDatasheetOverride", id),
    syncPrices: async () => act("syncPrices"),
    listProviders: async () => {
      await act("listProviders");
      return providers;
    },
    createProvider: async (input) => act("createProvider", input),
    deleteProvider: async (name) => act("deleteProvider", name),
    createProviderKey: async (provider, input) => {
      await act("createProviderKey", provider, input);
      return { id: "k_new", ...KEY, name: input.name };
    },
    updateProviderKey: async (provider, keyId, change) => {
      await act("updateProviderKey", provider, keyId, change);
      return { id: keyId, ...KEY };
    },
    deleteProviderKey: async (provider, keyId) =>
      act("deleteProviderKey", provider, keyId),
    refreshProviderModels: async (provider) =>
      act("refreshProviderModels", provider),
  });
  return { client, calls };
};

/** Two kinds as the gateway would describe them: a plain key, and one with a block. */
const KINDS: GatewayProviderKinds = {
  providers: [
    {
      name: "openai",
      isCustomBase: true,
      isKeyValueOptional: false,
      keySchema: { type: "object", properties: {} },
      secretFields: ["value"],
    },
    {
      name: "azure",
      isCustomBase: false,
      isKeyValueOptional: true,
      keySchema: {
        type: "object",
        properties: {
          azure_key_config: {
            type: "object",
            properties: {
              endpoint: { type: "string" },
              client_secret: { type: "string" },
            },
          },
        },
      },
      secretFields: ["value", "azure_key_config.client_secret"],
    },
  ],
  customRequestTypes: ["chat_completion"],
  maxCustomNameLength: 50,
  modelModes: ["chat", "embedding"],
};

const HUMAIN: GatewayProvider = {
  name: "humain",
  baseProvider: "openai",
  baseUrl: "https://api.humain.example",
  stream: { sendsNoDoneMarker: false, usageComesLast: false },
  status: "active",
  keys: [
    { id: "k_riyadh", ...KEY, name: "riyadh" },
    { id: "k_dammam", ...KEY, name: "dammam" },
  ],
};

const TERMS = {
  region: "sa",
  retentionDays: 0,
  trainsOnData: false,
  agreement: "direct",
  source: "contract 2026-11",
  verifiedOn: "2026-11-24",
} as const;

describe.skipIf(!adminUrl)("provider accounts", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let accounts: typeof import("../accounts");
  let providers: typeof import("../terms");

  const termsOf = async () =>
    (await sql`select key_id from provider_endpoint order by key_id`).map(
      (row) => String(row.key_id),
    );

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    accounts = await import("../accounts");
    providers = await import("../terms");
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('staff1', 'Staff', 'staff@example.com', true, now(), now())`;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("passes a new provider and a new key to the gateway as given", async () => {
    const gateway = fakeGateway([]);
    await accounts.createProviderAccount(
      {
        name: "humain",
        baseProvider: "openai",
        baseUrl: "https://api.humain.example",
      },
      gateway.client,
    );
    const { key } = await accounts.createProviderKey(
      "humain",
      { name: "riyadh", value: "sk-live-secret" },
      gateway.client,
    );

    expect(gateway.calls).toEqual([
      [
        "createProvider",
        {
          name: "humain",
          baseProvider: "openai",
          baseUrl: "https://api.humain.example",
        },
      ],
      [
        "createProviderKey",
        "humain",
        { name: "riyadh", value: "sk-live-secret" },
      ],
    ]);
    // what comes back is the masked key, never the secret
    expect(JSON.stringify(key)).not.toContain("sk-live-secret");
  });

  it.each([
    [409, "", 409, "admin:providers.accounts.error.exists"],
    [404, "", 404, "error.notFound"],
    [503, "", 503, "error.general"],
    [undefined, "", 503, "error.general"],
  ])(
    "answers a gateway %s with %s %s",
    async (gatewayStatus, body, status, code) => {
      const gateway = fakeGateway([], { status: gatewayStatus, body });
      await expect(
        accounts.createProviderAccount({ name: "openai" }, gateway.client),
      ).rejects.toMatchObject({ status, code });
    },
  );

  it("passes on why the gateway refused, so staff can fix it", async () => {
    const gateway = fakeGateway([], {
      status: 400,
      body: '{"error":{"message":"Invalid base URL: private address"}}',
    });
    await expect(
      accounts.createProviderAccount(
        { name: "x1", baseProvider: "openai", baseUrl: "http://10.0.0.1" },
        gateway.client,
      ),
    ).rejects.toMatchObject({
      status: 400,
      code: "admin:providers.accounts.error.refused",
      message: "Invalid base URL: private address",
    });
  });

  it("sends a key's blocks when they have the shape its provider's kind describes", async () => {
    const gateway = fakeGateway([
      { ...HUMAIN, name: "azure", baseProvider: null },
    ]);
    const config = {
      azure_key_config: {
        endpoint: "https://lemru.openai.azure.com",
        client_secret: "azure-client-secret",
      },
    };
    const { audit } = await accounts.createProviderKey(
      "azure",
      { name: "main", config },
      gateway.client,
    );

    expect(gateway.calls).toEqual([
      ["createProviderKey", "azure", { name: "main", config }],
    ]);
    // the audit entry is the key as the gateway showed it, never what was typed
    expect(JSON.stringify(audit)).not.toContain("azure-client-secret");
    expect(audit.before).toBeNull();
  });

  it.each([
    [
      "a field the kind does not have",
      { azure_key_config: { endpoint: "https://a.example", api_version: "1" } },
      "azure_key_config.api_version is not a field of this provider's key",
    ],
    [
      "a block of another provider",
      { vertex_key_config: { region: "me-central2" } },
      "vertex_key_config is not a field of this provider's key",
    ],
    [
      "a reference to the gateway's own secrets",
      { azure_key_config: { endpoint: "env.DATABASE_URL" } },
      "azure_key_config.endpoint must be the value itself, not a reference",
    ],
    [
      "an object where text belongs",
      { azure_key_config: { endpoint: { value: "x", type: "env" } } },
      "azure_key_config.endpoint must be text",
    ],
  ])(
    "refuses %s before the gateway is asked",
    async (_what, config, message) => {
      const gateway = fakeGateway([
        { ...HUMAIN, name: "azure", baseProvider: null },
      ]);
      await expect(
        accounts.createProviderKey(
          "azure",
          { name: "main", config },
          gateway.client,
        ),
      ).rejects.toMatchObject({ status: 400, message });
      await expect(
        accounts.updateProviderKey(
          "azure",
          "k_riyadh",
          { config },
          gateway.client,
        ),
      ).rejects.toMatchObject({ status: 400, message });
      expect(gateway.calls).toEqual([]);
    },
  );

  it("records a changed key as it was and as it is, its secrets blanked", async () => {
    const stored = {
      id: "k_az",
      ...KEY,
      config: {
        azure_key_config: {
          endpoint: "https://old.example",
          client_secret: "abcd****wxyz",
        },
        use_anthropic_endpoints: false,
      },
    };
    const gateway = fakeGateway([
      { ...HUMAIN, name: "azure", baseProvider: null, keys: [stored] },
    ]);
    const { key, audit } = await accounts.updateProviderKey(
      "azure",
      "k_az",
      { weight: 2 },
      gateway.client,
    );

    expect(audit.before).toMatchObject({
      id: "k_az",
      config: {
        azure_key_config: {
          endpoint: "https://old.example",
          client_secret: "[redacted]",
        },
      },
    });
    expect(JSON.stringify(audit)).not.toContain("abcd****wxyz");
    expect(JSON.stringify(audit)).not.toContain(KEY.maskedValue);
    // a switch of another provider's kind is not this key's
    expect(audit.before).not.toHaveProperty("config.use_anthropic_endpoints");
    expect(key.id).toBe("k_az");
  });

  it("asks the gateway to read its price list again", async () => {
    const gateway = fakeGateway([]);
    await accounts.syncProviderPrices(gateway.client);
    expect(gateway.calls).toEqual([["syncPrices"]]);
  });

  it("removes a key's terms with the key, and only that key's", async () => {
    for (const keyId of ["k_riyadh", "k_dammam"]) {
      await providers.setProviderTerms(
        { keyId, ...TERMS, staffId: "staff1" },
        listing(),
      );
    }
    const gateway = fakeGateway([HUMAIN]);

    await accounts.deleteProviderKey(
      "humain",
      "k_riyadh",
      "staff1",
      gateway.client,
    );

    expect(gateway.calls).toEqual([
      ["deleteProviderKey", "humain", "k_riyadh"],
    ]);
    expect(await termsOf()).toEqual(["k_dammam"]);
  });

  it("keeps the terms when the gateway did not delete the key", async () => {
    const gateway = fakeGateway([HUMAIN], { status: 503 });
    await expect(
      accounts.deleteProviderKey(
        "humain",
        "k_dammam",
        "staff1",
        gateway.client,
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(await termsOf()).toEqual(["k_dammam"]);
  });

  it("removes the terms of every key of a deleted provider", async () => {
    await providers.setProviderTerms(
      { keyId: "k_riyadh", ...TERMS, staffId: "staff1" },
      listing(),
    );
    const gateway = fakeGateway([HUMAIN]);

    await accounts.deleteProviderAccount("humain", "staff1", gateway.client);

    expect(gateway.calls).toEqual([
      ["listProviders"],
      ["deleteProvider", "humain"],
    ]);
    expect(await termsOf()).toEqual([]);
  });

  it("takes a deleted provider off the catalog: its draft goes, a published model it alone served is hidden", async () => {
    const catalog = await import("../../catalog/models");
    await catalog.syncDraftsFromGateway([
      { name: "allam-draft", provider: "humain" },
      { name: "allam-live", provider: "humain" },
    ]);
    await catalog.setCatalogModelStatus({
      id: "humain/allam-live",
      status: "published",
      staffId: "staff1",
    });

    const removed = await accounts.deleteProviderAccount(
      "humain",
      "staff1",
      fakeGateway([HUMAIN]).client,
    );

    expect(removed.catalog).toEqual({ endpoints: 2, removed: 1, hidden: 1 });
    const models = await catalog.listCatalogModels();
    expect(
      models.find((model) => model.id === "humain/allam-draft"),
    ).toBeUndefined();
    expect(
      models.find((model) => model.id === "humain/allam-live"),
    ).toMatchObject({
      status: "hidden",
      endpoints: [],
    });
  });

  it("removes a deleted provider's model definitions first: the gateway would keep them", async () => {
    const row = {
      provider: "humain",
      mode: "chat",
      upstream: null,
      effective: null,
    };
    const gateway = fakeGateway([HUMAIN], undefined, [
      { ...row, model: "allam-2", isCustom: true, overrideIds: ["o1"] },
      // a row the gateway synced is not ours to remove
      { ...row, model: "known", isCustom: false, overrideIds: ["o2"] },
    ]);

    await accounts.deleteProviderAccount("humain", "staff1", gateway.client);

    expect(gateway.calls).toEqual([
      ["deleteDatasheetOverride", "o1"],
      ["listProviders"],
      ["deleteProvider", "humain"],
    ]);
  });
});

/** The gateway as setProviderTerms needs it: one that lists HUMAIN's keys. */
function listing() {
  const { client } = fakeGateway([HUMAIN]);
  return {
    ...client,
    listProviderKeys: async () =>
      HUMAIN.keys.map((key) => ({
        id: key.id,
        name: key.name,
        provider: HUMAIN.name,
        isEnabled: true,
      })),
  };
}
