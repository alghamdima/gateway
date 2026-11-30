import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type { ChildProcess } from "node:child_process";

// The provider integration against the real gateway (ADR 0021): what a
// provider needs is read from it, and a key goes in, comes back and changes
// the way the staff pages rely on. Skips without DATABASE_URL and
// GATEWAY_E2E_BINARY (built from apps/gateway/transports).
const adminUrl = process.env.DATABASE_URL;
const binary = process.env.GATEWAY_E2E_BINARY;
const ADMIN_USER = "control-plane";
const ADMIN_PASSWORD = "e2e-gateway-admin-password";

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });

describe.skipIf(!adminUrl || !binary)("providers on the real gateway", () => {
  let database: TestDatabase;
  let gateway: ChildProcess;
  let appDir = "";
  let accounts: typeof import("../accounts");
  let kinds: typeof import("../kinds");

  /** Whether the gateway's own store holds this text anywhere in its keys. */
  const gatewayHolds = (text: string) => {
    const store = new DatabaseSync(join(appDir, "config.db"), {
      readOnly: true,
    });
    try {
      return store
        .prepare("select * from config_keys")
        .all()
        .some((row) => JSON.stringify(row).includes(text));
    } finally {
      store.close();
    }
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    appDir = mkdtempSync(join(tmpdir(), "providers-e2e-"));
    writeFileSync(
      join(appDir, "config.json"),
      JSON.stringify({
        auth_config: {
          admin_username: ADMIN_USER,
          admin_password: ADMIN_PASSWORD,
          is_enabled: true,
        },
      }),
    );
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    gateway = spawn(
      binary ?? "",
      [
        "-allow-sqlite",
        "-app-dir",
        appDir,
        "-port",
        String(port),
        "-host",
        "127.0.0.1",
      ],
      { stdio: "ignore" },
    );
    for (let attempt = 0; attempt < 300; attempt++) {
      const isUp = await fetch(`${url}/health`).then(
        (response) => response.ok,
        () => false,
      );
      if (isUp) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    process.env.DATABASE_URL = database.url;
    process.env.GATEWAY_URL = url;
    process.env.GATEWAY_ADMIN_USERNAME = ADMIN_USER;
    process.env.GATEWAY_ADMIN_PASSWORD = ADMIN_PASSWORD;
    process.env.SKIP_ENV_VALIDATION = "1";
    accounts = await import("../accounts");
    kinds = await import("../kinds");
  }, 120_000);

  afterAll(async () => {
    gateway?.kill();
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await database.drop();
  });

  it("reads from the gateway what each provider needs from a key", async () => {
    const answer = await kinds.getProviderKinds();
    const kindOf = (name: string) =>
      answer.providers.find((kind) => kind.name === name);

    expect(answer.providers.length).toBeGreaterThan(30);
    expect(answer.customRequestTypes).toContain("chat_completion");
    expect(answer.maxCustomNameLength).toBe(50);

    // a plain key
    expect(kindOf("groq")).toMatchObject({
      isKeyValueOptional: false,
      secretFields: ["value"],
    });
    expect(kindOf("groq")?.keySchema.properties).toEqual({});
    // a key with a block of its own, its fields in the gateway's order
    const azure = kindOf("azure")?.keySchema.properties?.azure_key_config;
    expect(azure?.required).toEqual(["endpoint"]);
    expect(azure?.["x-order"]?.[0]).toBe("endpoint");
    expect(kindOf("azure")?.secretFields).toContain(
      "azure_key_config.client_secret",
    );
    expect(kindOf("azure")?.secretFields).not.toContain(
      "azure_key_config.endpoint",
    );
    // what a provider of our own may be built on
    expect(kindOf("openai")?.isCustomBase).toBe(true);
    expect(kindOf("azure")?.isCustomBase).toBe(false);
    // no hint that a value can be a reference reaches staff
    expect(JSON.stringify(answer)).not.toContain("env. prefix");
  });

  it("has no provider that is a server of one's own, and none can be added by name", async () => {
    const names = (await kinds.getProviderKinds()).providers.map(
      (kind) => kind.name,
    );
    for (const name of ["ollama", "vllm", "sgl"]) {
      expect(names).not.toContain(name);
      // neither as a provider the gateway has built in, which it no longer is
      await expect(
        accounts.createProviderAccount({ name }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("Unknown provider"),
      });
      // nor as the name of a provider of our own: the datasheet still prices models under it
      await expect(
        accounts.createProviderAccount({
          name,
          baseProvider: "openai",
          baseUrl: "https://example.com",
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("no longer has"),
      });
    }
  });

  it("refuses a name for a provider of our own that the catalog would file under another", async () => {
    await expect(
      accounts.createProviderAccount({
        name: "my-cohere-proxy",
        baseProvider: "openai",
        baseUrl: "https://example.com",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('filed under "cohere"'),
    });
  });

  it("takes a key whose provider needs a block, and says how its check went", async () => {
    await accounts.createProviderAccount({ name: "cloudflare" });

    // the gateway names the field it misses
    await expect(
      accounts.createProviderKey("cloudflare", {
        name: "no-block",
        value: "cloudflare-token-without-an-account",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message:
        "cloudflare_key_config.account_id is required for Cloudflare keys",
    });

    const { key, audit } = await accounts.createProviderKey("cloudflare", {
      name: "main",
      value: "cloudflare-secret-token-0123456789",
      config: { cloudflare_key_config: { account_id: "account-one" } },
    });

    expect(key.config).toEqual({
      cloudflare_key_config: { account_id: "account-one" },
    });
    // no such Cloudflare account: the gateway tried the key and says so
    expect(key.status).toBe("list_models_failed");
    expect(key.statusMessage).not.toBe("");
    expect(JSON.stringify({ key, audit })).not.toContain(
      "cloudflare-secret-token-0123456789",
    );
    expect(gatewayHolds("cloudflare-secret-token-0123456789")).toBe(true);

    const listed = (await accounts.listProviderAccounts()).find(
      (provider) => provider.name === "cloudflare",
    );
    expect(listed?.keys).toMatchObject([
      { name: "main", config: key.config, status: "list_models_failed" },
    ]);
  });

  it("changes only what is named, and keeps a secret whose mask is sent back", async () => {
    const cloudflare = (await accounts.listProviderAccounts()).find(
      (provider) => provider.name === "cloudflare",
    );
    const stored = cloudflare?.keys[0];
    expect(stored).toBeDefined();

    const { key, audit } = await accounts.updateProviderKey(
      "cloudflare",
      stored?.id ?? "",
      {
        name: "renamed",
        weight: 2,
        // what an edit form sends for a secret it did not touch
        value: stored?.maskedValue,
        config: { cloudflare_key_config: { account_id: "account-two" } },
      },
    );

    expect(key).toMatchObject({
      name: "renamed",
      weight: 2,
      config: { cloudflare_key_config: { account_id: "account-two" } },
    });
    expect(audit.before).toMatchObject({
      name: "main",
      config: { cloudflare_key_config: { account_id: "account-one" } },
    });
    expect(audit.after).toMatchObject({ name: "renamed", weight: 2 });
    expect(gatewayHolds("cloudflare-secret-token-0123456789")).toBe(true);

    // a new value replaces the old one
    await accounts.updateProviderKey("cloudflare", stored?.id ?? "", {
      value: "cloudflare-rotated-token-9876543210",
    });
    expect(gatewayHolds("cloudflare-rotated-token-9876543210")).toBe(true);
    expect(gatewayHolds("cloudflare-secret-token-0123456789")).toBe(false);
  });

  it("keeps a secret inside a block when the block comes back with its mask", async () => {
    await accounts.createProviderAccount({ name: "databricks" });
    const { key } = await accounts.createProviderKey("databricks", {
      name: "workspace",
      config: {
        databricks_key_config: {
          workspace_url: "https://example.com",
          client_id: "databricks-client-id-0123456789",
          client_secret: "databricks-client-secret-0123456789",
        },
      },
    });
    const block = key.config.databricks_key_config as Record<string, string>;
    // the gateway shows the address and masks the credentials
    expect(block.workspace_url).toBe("https://example.com");
    expect(block.client_secret).not.toContain("secret-0123");

    const { audit } = await accounts.updateProviderKey("databricks", key.id, {
      config: {
        databricks_key_config: { ...block, api_format: "model_serving" },
      },
    });

    expect(gatewayHolds("databricks-client-secret-0123456789")).toBe(true);
    expect(audit.after).toMatchObject({
      config: {
        databricks_key_config: {
          api_format: "model_serving",
          client_secret: "[redacted]",
        },
      },
    });
  });

  it("never passes a reference to the gateway's own secrets", async () => {
    await expect(
      accounts.createProviderKey("cloudflare", {
        name: "leak",
        config: {
          cloudflare_key_config: { account_id: "env.GATEWAY_ADMIN_PASSWORD" },
        },
      }),
    ).rejects.toMatchObject({
      status: 400,
      message:
        "cloudflare_key_config.account_id must be the value itself, not a reference",
    });
  });
});
