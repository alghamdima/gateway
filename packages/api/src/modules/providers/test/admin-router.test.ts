import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fakeGatewayClient } from "@workspace/gateway-client/testing";

import {
  createProviderKeySchema,
  updateProviderKeySchema,
} from "../../../schema";

import type { TestDatabase } from "@workspace/db/testing";
import type { GatewayClient } from "@workspace/gateway-client/server";

// The routes under test talk to the gateway, and mark the policies to push again when a provider
// or a key comes or goes: a database of its own. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const gatewayRef = vi.hoisted(() => ({
  current: undefined as GatewayClient | undefined,
}));

vi.mock("@workspace/gateway-client/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/gateway-client/server")>();
  return {
    ...actual,
    getGateway: () => {
      if (!gatewayRef.current) {
        throw new Error("no gateway for this test");
      }
      return gatewayRef.current;
    },
  };
});
// the session layer brings the email templates with it; these routes need neither
vi.mock("@workspace/auth/server", () => ({ auth: { api: {} } }));
vi.mock("@workspace/i18n", async () => {
  const z = await import("zod");
  return { getValidationLocale: () => z.locales.en };
});
vi.mock("@workspace/i18n/server", () => ({ getLocaleFromRequest: () => "en" }));

describe.skipIf(!adminUrl)("the staff routes of a provider", () => {
  let database: TestDatabase;

  // a database of its own: adding or removing a provider or a key marks the policies to push again
  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await database.drop();
  });

  it("passes the gateway's live limits on, for staff who may read providers", async () => {
    const limits = {
      windowMinutes: 60,
      keys: [
        {
          provider: "openai",
          keyId: "key-1",
          keyName: "OpenAI main",
          models: [],
          refusals: [{ class: "quota" as const, inWindow: 1, lastAt: null }],
        },
      ],
    };
    gatewayRef.current = fakeGatewayClient({
      listProviderLimits: async () => limits,
    });
    const { providersRouter } = await import("../admin-router");
    const app = new Hono().route("/providers", providersRouter as never);

    const response = await app.request("/providers/limits");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(limits);

    const { canAccessAdminRoute, findAccessRule } =
      await import("../../admin/access");
    expect(findAccessRule("GET", "/providers/limits")?.audit).toBeUndefined();
    expect(
      canAccessAdminRoute({ role: "admin" }, "GET", "/providers/limits"),
    ).toBe(true);
    expect(
      canAccessAdminRoute({ role: "support" }, "GET", "/providers/limits"),
    ).toBe(
      canAccessAdminRoute({ role: "support" }, "GET", "/providers/readiness"),
    );
  });

  it("names the provider it made for the audit entry", async () => {
    const created: unknown[] = [];
    gatewayRef.current = fakeGatewayClient({
      createProvider: async (input) => {
        created.push(input);
      },
    });
    const { providersRouter } = await import("../admin-router");
    let target: string | undefined;
    const app = new Hono<{ Variables: { auditTargetId?: string } }>()
      .use(async (c, next) => {
        await next();
        target = c.var.auditTargetId;
      })
      .route("/providers", providersRouter as never);

    const response = await app.request("/providers/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "acme" }),
    });

    expect(response.status).toBe(200);
    expect(created).toEqual([{ name: "acme" }]);
    expect(target).toBe("acme");
  });
});

describe("a key value typed by staff", () => {
  it.each([
    "env.DATABASE_URL",
    "vault.kv/prod",
    "  env.X",
    '"env.DATABASE_URL"',
    "`vault.kv/prod`",
    '{"ref":"env.DATABASE_URL","type":"env"}',
    '{"value":"","ref":"env.X","type":"env"}',
    '{"env_var":"env.X","from_env":true}',
  ])(
    "is refused when it is a reference to the gateway's own secrets: %s",
    (value) => {
      expect(
        createProviderKeySchema.safeParse({ name: "main", value }).success,
      ).toBe(false);
      expect(updateProviderKeySchema.safeParse({ value }).success).toBe(false);
    },
  );

  it.each([
    "sk-live-123",
    "environment",
    '{"type":"service_account","project_id":"p","private_key":"k"}',
    '"quoted but plain"',
    "[1,2]",
  ])("is accepted when it is the value itself: %s", (value) => {
    expect(
      createProviderKeySchema.safeParse({ name: "main", value }).success,
    ).toBe(true);
  });
});
