import { describe, expect, it } from "vitest";

import { perMillion, perToken } from "./format";

describe("token rates per million tokens", () => {
  it("shows a stored rate per million tokens, exactly", () => {
    expect(perMillion("0.000001")).toBe("1");
    expect(perMillion("0.0000025")).toBe("2.5");
    expect(perMillion("0.00001")).toBe("10");
    expect(perMillion("0.000000075")).toBe("0.075");
    expect(perMillion("0.000001000000000000000000000000")).toBe("1");
    expect(perMillion("0")).toBe("0");
  });

  it("stores what staff type per million tokens, and reads back the same", () => {
    expect(perToken("1")).toBe("0.000001");
    expect(perToken("2.5")).toBe("0.0000025");
    expect(perToken("150")).toBe("0.00015");
    for (const typed of ["1", "2.5", "0.075", "150", "0"]) {
      expect(perMillion(perToken(typed))).toBe(typed);
    }
  });
});
