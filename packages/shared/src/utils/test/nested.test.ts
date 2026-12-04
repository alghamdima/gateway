import { describe, expect, it } from "vitest";

import { getNested, setNested, withoutBlanks } from "../nested";

describe("getNested", () => {
  const source = { block: { endpoints: { runtime: "host" }, scopes: ["a"] } };

  it("reads a value at any depth", () => {
    expect(getNested(source, ["block", "endpoints", "runtime"])).toBe("host");
    expect(getNested(source, ["block", "scopes"])).toEqual(["a"]);
    expect(getNested(source, [])).toBe(source);
  });

  it("is undefined when a step is missing or is not a group", () => {
    expect(getNested(source, ["block", "nope", "runtime"])).toBeUndefined();
    expect(getNested(source, ["block", "scopes", "0"])).toBeUndefined();
    expect(getNested(undefined, ["block"])).toBeUndefined();
  });
});

describe("setNested", () => {
  it("sets a value, creating the groups on the way", () => {
    expect(setNested({}, ["block", "endpoints", "runtime"], "host")).toEqual({
      block: { endpoints: { runtime: "host" } },
    });
  });

  it("keeps the other fields and does not change the source", () => {
    const source = { block: { region: "sa", url: "old" }, other: true };
    const next = setNested(source, ["block", "url"], "new");

    expect(next).toEqual({ block: { region: "sa", url: "new" }, other: true });
    expect(source.block.url).toBe("old");
  });

  it("replaces a value that was not a group when the path goes through it", () => {
    expect(setNested({ block: "text" }, ["block", "url"], "x")).toEqual({
      block: { url: "x" },
    });
  });
});

describe("withoutBlanks", () => {
  it("drops empty text, empty lists and the groups left with nothing", () => {
    expect(
      withoutBlanks({
        block: { url: "host", note: "", scopes: [], endpoints: { s3: "" } },
        empty: { inner: { deeper: undefined } },
      }),
    ).toEqual({ block: { url: "host" } });
  });

  it("keeps false and zero: they are answers", () => {
    expect(withoutBlanks({ block: { isOn: false, count: 0 } })).toEqual({
      block: { isOn: false, count: 0 },
    });
  });
});
