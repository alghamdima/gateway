import { describe, expect, it } from "vitest";

import { accessForKey, allows, listsFor } from "../rule";

import type { AccessLists, CatalogEndpoint, KeyPolicies } from "../rule";
import type { VirtualKeyAccess } from "@workspace/gateway-client/server";

const lists = (
  models: string[] | null,
  providers: string[] | null = null,
): AccessLists => ({ models, providers });

const key = (policies: Partial<KeyPolicies>): KeyPolicies => ({
  workspace: null,
  creator: null,
  hasCreator: true,
  own: null,
  ...policies,
});

const A = "openai/gpt-4o";
const B = "openai/gpt-4o-mini";
const C = "anthropic/claude";

describe("the lists that apply to a key", () => {
  const cases: [string, KeyPolicies | undefined, AccessLists][] = [
    ["no policy anywhere", undefined, lists(null)],
    ["no policy assigned", key({}), lists(null)],
    [
      "the workspace default alone",
      key({ workspace: lists([A, B]) }),
      lists([A, B]),
    ],
    ["the maker's alone", key({ creator: lists([A]) }), lists([A])],
    ["the key's own alone", key({ own: lists([B]) }), lists([B])],
    [
      "default and maker intersect",
      key({ workspace: lists([A, B]), creator: lists([B, C]) }),
      lists([B]),
    ],
    [
      "default and own intersect",
      key({ workspace: lists([A, B]), own: lists([A, C]) }),
      lists([A]),
    ],
    [
      "maker and own intersect",
      key({ creator: lists([A, C]), own: lists([C]) }),
      lists([C]),
    ],
    [
      "all three intersect",
      key({
        workspace: lists([A, B, C]),
        creator: lists([A, B]),
        own: lists([B, C]),
      }),
      lists([B]),
    ],
    [
      "lists with nothing in common allow nothing",
      key({ workspace: lists([A]), own: lists([B]) }),
      lists([]),
    ],
    [
      "a key nobody made follows only the default and its own",
      key({
        workspace: lists([A, B]),
        creator: lists([C]),
        hasCreator: false,
        own: lists([A]),
      }),
      lists([A]),
    ],
    [
      "a key whose maker left no longer follows the maker's",
      key({ creator: lists([A]), hasCreator: false }),
      lists(null),
    ],
    [
      "a null list restricts nothing",
      key({ workspace: lists(null, ["openai"]), own: lists([A]) }),
      lists([A], ["openai"]),
    ],
    [
      "an empty list restricts nothing, as a null one",
      key({ workspace: lists([], []), own: lists([A], ["openai"]) }),
      lists([A], ["openai"]),
    ],
    [
      "providers intersect on their own",
      key({
        workspace: lists(null, ["openai", "azure"]),
        creator: lists([A], ["azure", "bedrock"]),
        own: lists(null, ["azure"]),
      }),
      lists([A], ["azure"]),
    ],
    [
      "providers with nothing in common allow nothing",
      key({ workspace: lists(null, ["openai"]), own: lists(null, ["azure"]) }),
      lists(null, []),
    ],
  ];
  it.each(cases)("%s", (_name, policies, expected) => {
    expect(listsFor(policies)).toEqual(expected);
  });

  it("allows a model as a provider serves it only when both lists do", () => {
    expect(allows(lists(null), "openai", A)).toBe(true);
    expect(allows(lists([A]), "openai", A)).toBe(true);
    expect(allows(lists([A]), "openai", B)).toBe(false);
    expect(allows(lists([A], ["azure"]), "openai", A)).toBe(false);
    expect(allows(lists([A], ["azure"]), "azure", A)).toBe(true);
    expect(allows(lists([]), "openai", A)).toBe(false);
  });
});

/** Each provider kept with no model: nothing new starts on it, what was made there is read back. */
const noModel = (
  providers: { provider: string; keyIds: string[] }[],
): VirtualKeyAccess => ({
  allowAll: false,
  providers: providers.map((entry) => ({ ...entry, models: [] })),
});

describe("what a key may reach in the gateway", () => {
  const endpoints: CatalogEndpoint[] = [
    { modelId: A, provider: "openai", providerModel: "gpt-4o" },
    { modelId: A, provider: "azure", providerModel: "gpt-4o-deployment" },
    { modelId: B, provider: "openai", providerModel: "gpt-4o-mini" },
    { modelId: C, provider: "anthropic", providerModel: "claude" },
  ];
  const catalog = { providers: ["openai", "azure", "anthropic"], endpoints };
  const OPEN: VirtualKeyAccess = { allowAll: true };
  /** A data policy that leaves one key of openai and one of azure. */
  const POLICY = {
    allowAll: false as const,
    providers: [
      { provider: "openai", keyIds: ["k_openai"] },
      { provider: "azure", keyIds: ["k_azure"] },
    ],
  };
  const NOTHING: VirtualKeyAccess = { allowAll: false, providers: [] };
  const EVERY = catalog.providers.map((provider) => ({
    provider,
    keyIds: ["*"],
  }));

  const cases: [
    string,
    VirtualKeyAccess,
    KeyPolicies | undefined,
    VirtualKeyAccess,
  ][] = [
    ["no policy: an open data policy stays open", OPEN, undefined, OPEN],
    ["no policy: the data policy's access as it is", POLICY, key({}), POLICY],
    [
      "models, open data policy: each provider that serves one, under its own names",
      OPEN,
      key({ own: lists([A]) }),
      {
        allowAll: false,
        providers: [
          { provider: "openai", keyIds: ["*"], models: ["gpt-4o"] },
          { provider: "azure", keyIds: ["*"], models: ["gpt-4o-deployment"] },
          { provider: "anthropic", keyIds: ["*"], models: [] },
        ],
      },
    ],
    [
      "providers, open data policy: every model of those providers",
      OPEN,
      key({ workspace: lists(null, ["anthropic", "gone"]) }),
      {
        allowAll: false,
        providers: [
          { provider: "openai", keyIds: ["*"], isExcluded: true },
          { provider: "azure", keyIds: ["*"], isExcluded: true },
          { provider: "anthropic", keyIds: ["*"] },
        ],
      },
    ],
    [
      "models and providers, under a data policy: its keys, narrowed",
      POLICY,
      key({ workspace: lists([A, B]), own: lists(null, ["openai"]) }),
      {
        allowAll: false,
        providers: [
          {
            provider: "openai",
            keyIds: ["k_openai"],
            models: ["gpt-4o", "gpt-4o-mini"],
          },
          { provider: "azure", keyIds: ["k_azure"], isExcluded: true },
        ],
      },
    ],
    [
      "a model the data policy's providers do not serve: no model of any of them",
      POLICY,
      key({ own: lists([C]) }),
      noModel(POLICY.providers),
    ],
    [
      "lists with nothing in common: no model, never every model",
      OPEN,
      key({ workspace: lists([A]), own: lists([B]) }),
      noModel(EVERY),
    ],
    [
      "a model the catalog no longer has: no model",
      OPEN,
      key({ own: lists(["gone/model"]) }),
      noModel(EVERY),
    ],
    [
      "a data policy that allows nothing stays so",
      NOTHING,
      key({ own: lists([A]) }),
      NOTHING,
    ],
  ];
  it.each(cases)("%s", (_name, base, policies, expected) => {
    expect(accessForKey(base, policies, catalog)).toEqual(expected);
  });

  it("never names a pattern, or one name twice", () => {
    const access = accessForKey(OPEN, key({ own: lists([A]) }), {
      providers: ["openai"],
      endpoints: [
        { modelId: A, provider: "openai", providerModel: "GPT-4o" },
        { modelId: A, provider: "openai", providerModel: "gpt-4o" },
        { modelId: A, provider: "openai", providerModel: "*" },
        { modelId: A, provider: "openai", providerModel: "regex:.*" },
      ],
    });
    expect(access).toEqual({
      allowAll: false,
      providers: [{ provider: "openai", keyIds: ["*"], models: ["GPT-4o"] }],
    });
  });
});
