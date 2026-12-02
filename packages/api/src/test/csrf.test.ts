import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { csrfGuard } from "../lib/csrf";

// The forgery protection covers what a browser calls with cookies, not the public API, which an
// SDK calls with a key: its DELETE carries no body and no Content-Type (C8, batches).
const app = new Hono()
  .basePath("/api")
  .use(csrfGuard((origin) => origin === "https://lemru.example"))
  .delete("/v1/batches/:id", (c) => c.json({ deleted: true }))
  .delete("/keys/:id", (c) => c.json({ deleted: true }));

describe("forgery protection", () => {
  it("lets an SDK's DELETE through to the public API", async () => {
    const response = await app.request("/api/v1/batches/batch-1", {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
  });

  it("still refuses a form-like DELETE from elsewhere on the app's routes", async () => {
    const response = await app.request("/api/keys/key-1", {
      method: "DELETE",
      headers: { Origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
    const trusted = await app.request("/api/keys/key-1", {
      method: "DELETE",
      headers: { Origin: "https://lemru.example" },
    });
    expect(trusted.status).toBe(200);
  });
});
