import { afterEach, describe, expect, it } from "vitest";

import { publicOrigin } from "./public-origin";

describe("publicOrigin", () => {
  const before = process.env.URL;
  afterEach(() => {
    process.env.URL = before;
  });

  it("is the site's configured address, whatever address the request came in on", () => {
    process.env.URL = "https://lemru.example/some/path";
    expect(publicOrigin("http://localhost:3000/api/internal/low-balance")).toBe(
      "https://lemru.example",
    );
  });

  it("falls back to the request's own origin when no address is configured", () => {
    delete process.env.URL;
    expect(publicOrigin("http://localhost:3000/api/internal/low-balance")).toBe(
      "http://localhost:3000",
    );
  });
});
