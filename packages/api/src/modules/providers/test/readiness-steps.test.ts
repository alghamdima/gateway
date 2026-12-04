import { describe, expect, it } from "vitest";

import { readinessOf } from "../readiness-steps";

import type { ProviderFacts } from "../readiness-steps";

/** A provider with everything in place. */
const READY: ProviderFacts = {
  keys: [{ isEnabled: true, status: "success" }],
  keysWithTerms: 1,
  undefinedSoldModels: 0,
  undefinedModels: 0,
  pricedModels: 3,
  publishedModels: 2,
  publishedUnpriced: 0,
  hasLogo: true,
};

const stepOf = (facts: ProviderFacts, id: string) =>
  readinessOf(facts).steps.find((step) => step.id === id);

describe("a provider's readiness", () => {
  it("is ready when every step it cannot serve without is done", () => {
    const readiness = readinessOf(READY);
    expect(readiness.isReady).toBe(true);
    expect(readiness.next).toBeNull();
    expect(readiness.steps.map((step) => step.id)).toEqual([
      "key",
      "terms",
      "models",
      "prices",
      "published",
      "profile",
    ]);
    expect(readiness.steps.every((step) => step.isDone)).toBe(true);
  });

  it("serves without a logo: the profile is how it looks, not whether it works", () => {
    const readiness = readinessOf({ ...READY, hasLogo: false });
    expect(readiness.isReady).toBe(true);
    expect(stepOf({ ...READY, hasLogo: false }, "profile")).toMatchObject({
      isDone: false,
      isNeeded: false,
    });
  });

  it("serves without data terms: only a customer whose data policy asks for more is turned away", () => {
    const facts = { ...READY, keysWithTerms: 0 };
    expect(readinessOf(facts).isReady).toBe(true);
    expect(stepOf(facts, "terms")).toMatchObject({
      isDone: false,
      isNeeded: false,
    });
  });

  it("is not held back by models it lists and we do not sell", () => {
    const facts = { ...READY, undefinedModels: 300, undefinedSoldModels: 0 };
    expect(readinessOf(facts).isReady).toBe(true);
    expect(stepOf(facts, "models")).toMatchObject({
      isDone: true,
      count: 0,
      total: 300,
    });
  });

  it.each<[string, Partial<ProviderFacts>, string]>([
    ["no key", { keys: [], keysWithTerms: 0 }, "key"],
    [
      "a key the provider did not accept",
      { keys: [{ isEnabled: true, status: "list_models_failed" }] },
      "key",
    ],
    [
      "a key that is switched off",
      { keys: [{ isEnabled: false, status: "success" }] },
      "key",
    ],
    [
      "a key the gateway has not tried",
      { keys: [{ isEnabled: true, status: "" }] },
      "key",
    ],
    [
      "a model we sell that the datasheet does not know",
      { undefinedSoldModels: 2, undefinedModels: 2 },
      "models",
    ],
    ["no price", { pricedModels: 0 }, "prices"],
    ["a published model without a price", { publishedUnpriced: 1 }, "prices"],
    ["nothing published", { publishedModels: 0 }, "published"],
  ])("is not ready with %s, and says that is next", (_what, change, next) => {
    const readiness = readinessOf({ ...READY, ...change });
    expect(readiness.isReady).toBe(false);
    expect(readiness.next).toBe(next);
  });

  it("names the first thing to do when several are missing", () => {
    expect(
      readinessOf({
        ...READY,
        keysWithTerms: 0,
        pricedModels: 0,
        publishedModels: 0,
      }).next,
    ).toBe("prices");
  });

  it("counts what each step is about", () => {
    const facts: ProviderFacts = {
      ...READY,
      keys: [
        { isEnabled: true, status: "success" },
        { isEnabled: true, status: "list_models_failed" },
      ],
      keysWithTerms: 1,
      undefinedSoldModels: 4,
      undefinedModels: 9,
    };
    expect(stepOf(facts, "key")).toMatchObject({ count: 1, total: 2 });
    expect(stepOf(facts, "terms")).toMatchObject({ count: 1, total: 2 });
    expect(stepOf(facts, "models")).toMatchObject({
      count: 4,
      total: 9,
      isDone: false,
    });
    expect(stepOf(facts, "prices")).toMatchObject({ count: 3 });
    expect(stepOf(facts, "published")).toMatchObject({ count: 2 });
  });
});
