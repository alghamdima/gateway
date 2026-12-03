import { describe, expect, it } from "vitest";

import {
  isMultiplier,
  isTokenField,
  perMillion,
  perToken,
  ratesToShow,
  usdRate,
} from "./format";

const rate = (field: string) => ({ field });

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

  it("a row shows its named rates, or the first units of a price that has none", () => {
    expect(
      ratesToShow([
        rate("input_cost_per_token"),
        rate("output_cost_per_token"),
        rate("input_cost_per_token_batches"),
      ]),
    ).toEqual({
      shown: [rate("input_cost_per_token"), rate("output_cost_per_token")],
      more: 1,
    });
    // a video model's price has no named rate: its first two units, never "and 3 more units" alone
    expect(
      ratesToShow([
        rate("output_cost_per_video_per_second_720p"),
        rate("output_cost_per_video_per_second_1080p"),
        rate("output_cost_per_video_token"),
      ]),
    ).toEqual({
      shown: [
        rate("output_cost_per_video_per_second_720p"),
        rate("output_cost_per_video_per_second_1080p"),
      ],
      more: 1,
    });
    expect(ratesToShow([])).toEqual({ shown: [], more: 0 });
  });

  it("a rate in a price's history carries its currency, per million tokens for a token rate", () => {
    expect(usdRate("output_cost_per_token", "0.0000025")).toBe("$2.5 / 1M");
    expect(usdRate("output_cost_per_video_token", "0.000012")).toBe("$12 / 1M");
    expect(usdRate("output_cost_per_video_per_second_720p", "0.069504")).toBe(
      "$0.069504",
    );
    expect(usdRate("output_cost_per_image", "0.04")).toBe("$0.04");
    // a cost per session is per session, not per million tokens
    expect(usdRate("code_interpreter_cost_per_session", "0.03")).toBe("$0.03");
  });

  it("a multiplier is a plain number: no currency, and not per million tokens", () => {
    expect(isMultiplier("inference_geo_us_multiplier")).toBe(true);
    expect(isMultiplier("off_peak_cost_multiplier")).toBe(true);
    expect(isMultiplier("output_cost_per_token")).toBe(false);
    expect(usdRate("inference_geo_us_multiplier", "1.1")).toBe("1.1");
    expect(usdRate("off_peak_cost_multiplier", "0.5")).toBe("0.5");
    expect(isTokenField("inference_geo_us_multiplier")).toBe(false);
    expect(isTokenField("code_interpreter_cost_per_session")).toBe(false);
    expect(isTokenField("output_cost_per_token")).toBe(true);
    expect(isTokenField("output_cost_per_image")).toBe(false);
  });
});
