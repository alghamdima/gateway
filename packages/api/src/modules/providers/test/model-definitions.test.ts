import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import type {
  CustomModelDefinition,
  GatewayDatasheetEntry,
} from "@workspace/gateway-client/server";

// The module beside the gateway client reads the environment on import. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const row = (
  model: string,
  fields: Partial<GatewayDatasheetEntry> = {},
): GatewayDatasheetEntry => ({
  provider: "humain",
  model,
  mode: "chat",
  isCustom: false,
  upstream: null,
  effective: null,
  overrideIds: [],
  ...fields,
});

/** A gateway with a datasheet that custom rows can be saved to and removed from. */
const fakeGateway = (datasheet: GatewayDatasheetEntry[], listed: string[]) => {
  const state = {
    datasheet: [...datasheet],
    saved: [] as CustomModelDefinition[],
  };
  const client = fakeGatewayClient({
    listProviderKinds: async () => ({
      providers: [],
      customRequestTypes: [],
      maxCustomNameLength: 50,
      modelModes: ["chat", "embedding"],
    }),
    listDatasheetEntries: async () => state.datasheet,
    listModels: async () => [
      ...listed.map((name) => ({ name, provider: "humain" })),
      { name: "gpt-x", provider: "openai" },
    ],
    saveCustomModel: async (definition) => {
      state.saved.push(definition);
      state.datasheet = [
        ...state.datasheet.filter(
          (entry) =>
            !(
              entry.model === definition.model && entry.mode === definition.mode
            ),
        ),
        row(definition.model, {
          mode: definition.mode,
          isCustom: true,
          overrideIds: [`o-${definition.model}-${definition.mode}`],
          effective: {
            max_output_tokens: definition.maxOutputTokens,
            architecture: {
              input_modalities: definition.inputModalities,
              output_modalities: definition.outputModalities,
            },
          },
        }),
      ];
    },
    deleteDatasheetOverride: async (id) => {
      state.datasheet = state.datasheet.filter(
        (entry) => !entry.overrideIds.includes(id),
      );
    },
  });
  return { client, state };
};

const DEFINITION = {
  model: "allam-2",
  mode: "chat",
  maxOutputTokens: 4096,
  inputModalities: ["text" as const],
  outputModalities: ["text" as const],
};

describe.skipIf(!adminUrl)("a provider's model definitions", () => {
  let definitions: typeof import("../model-definitions");
  let kinds: typeof import("../kinds");

  beforeAll(async () => {
    definitions = await import("../model-definitions");
    kinds = await import("../kinds");
  });
  beforeEach(() => kinds.forgetProviderKinds());

  it("lists a provider's models with where each stands, what needs doing first", async () => {
    const { client } = fakeGateway(
      [
        row("synced", {
          upstream: { max_output_tokens: 8 },
          effective: { max_output_tokens: 8, context_length: 100 },
        }),
        row("ours", {
          isCustom: true,
          effective: {
            max_output_tokens: 16,
            architecture: { input_modalities: ["text", "image"] },
          },
        }),
      ],
      ["synced", "new-model"],
    );

    expect(await definitions.listProviderModels("humain", client)).toEqual([
      expect.objectContaining({
        model: "new-model",
        state: "undefined",
        isListed: true,
      }),
      expect.objectContaining({
        model: "ours",
        state: "defined",
        isListed: false,
        maxOutputTokens: 16,
        inputModalities: ["text", "image"],
      }),
      expect.objectContaining({
        model: "synced",
        state: "known",
        contextLength: 100,
      }),
    ]);
  });

  it("defines a model, and records it as it was and as it is", async () => {
    const { client, state } = fakeGateway([], ["allam-2"]);

    const { audit } = await definitions.defineProviderModel(
      "humain",
      DEFINITION,
      client,
    );

    expect(state.saved).toEqual([{ provider: "humain", ...DEFINITION }]);
    expect(audit.before).toBeNull();
    expect(audit.after).toEqual([
      expect.objectContaining({ model: "allam-2", maxOutputTokens: 4096 }),
    ]);
  });

  it("leaves a model one row when it is defined again under another mode", async () => {
    const { client, state } = fakeGateway([], ["allam-2"]);
    await definitions.defineProviderModel("humain", DEFINITION, client);
    await definitions.defineProviderModel(
      "humain",
      { ...DEFINITION, mode: "embedding", outputModalities: ["embeddings"] },
      client,
    );

    expect(state.datasheet.map((entry) => entry.mode)).toEqual(["embedding"]);
  });

  it("refuses a mode the gateway does not price under", async () => {
    const { client, state } = fakeGateway([], ["allam-2"]);
    await expect(
      definitions.defineProviderModel(
        "humain",
        { ...DEFINITION, mode: "telepathy" },
        client,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: "mode must be one of: chat, embedding",
    });
    expect(state.saved).toEqual([]);
  });

  it("removes a definition, and only a definition", async () => {
    const { client, state } = fakeGateway(
      [row("synced", { upstream: {}, overrideIds: ["keep"] })],
      [],
    );
    await definitions.defineProviderModel("humain", DEFINITION, client);

    const { audit } = await definitions.removeProviderModelDefinition(
      "humain",
      "allam-2",
      client,
    );
    expect(audit.after).toBeNull();
    expect(state.datasheet.map((entry) => entry.model)).toEqual(["synced"]);

    // a row the gateway synced is not a definition
    await expect(
      definitions.removeProviderModelDefinition("humain", "synced", client),
    ).rejects.toMatchObject({ status: 404 });
  });
});
