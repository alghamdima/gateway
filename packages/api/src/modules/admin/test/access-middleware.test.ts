import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recorded: { targetId?: string | null; action: string }[] = [];

vi.mock("@workspace/auth/server", () => ({
  clientIp: () => null,
  recordStaffAction: async (entry: { targetId?: string; action: string }) => {
    recorded.push(entry);
  },
}));

const build = async () => {
  const { enforceStaffAccess } = await import("../access-middleware");
  return (
    new Hono()
      .use(async (c, next) => {
        c.set("user" as never, { id: "staff_a", role: "admin" } as never);
        await next();
      })
      .use(enforceStaffAccess)
      // creating a provider: the path names nothing, the route names what it made
      .post("/api/admin/providers/accounts", async (c) => {
        const { name } = await c.req.json<{ name: string }>();
        c.set("auditTargetId" as never, name as never);
        return c.json({ isCreated: true });
      })
      .delete("/api/admin/providers/accounts/:provider", (c) =>
        c.json({ isDeleted: true }),
      )
  );
};

describe("the audit entry of a staff change", () => {
  beforeEach(() => {
    recorded.length = 0;
  });

  it("is about what the route says it made, when the path cannot name it", async () => {
    const app = await build();
    const response = await app.request("/api/admin/providers/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "acme" }),
    });
    expect(response.status).toBe(200);
    expect(recorded.map((entry) => entry.targetId)).toEqual(["acme"]);
  });

  it("is about what the path names otherwise", async () => {
    const app = await build();
    const response = await app.request("/api/admin/providers/accounts/acme", {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(recorded.map((entry) => entry.targetId)).toEqual(["acme"]);
  });
});
