import { describe, expect, it } from "vitest";

import {
  configOfKind,
  keyConfigProblem,
  keyForAudit,
  withoutReferenceHints,
} from "../key-config";

import type {
  GatewayProviderKind,
  KeySchemaNode,
} from "@workspace/gateway-client/server";

/** A key schema with every shape the gateway's schema uses. */
const SCHEMA: KeySchemaNode = {
  type: "object",
  properties: {
    vertex_key_config: {
      type: "object",
      properties: {
        region: { type: "string" },
        auth_credentials: { type: "string" },
        force_single_region: { type: "boolean" },
        scopes: { type: "array", items: { type: "string" } },
        aws_workload_identity: {
          type: "object",
          properties: {
            audience: { type: "string" },
            token_lifetime_seconds: { type: "integer" },
          },
        },
        extra_params: {
          type: "object",
          additionalProperties: { type: "string" },
        },
      },
    },
    use_anthropic_endpoints: { type: "boolean" },
  },
};

const KIND: GatewayProviderKind = {
  name: "vertex",
  isCustomBase: false,
  isKeyValueOptional: true,
  keySchema: SCHEMA,
  secretFields: [
    "value",
    "vertex_key_config.auth_credentials",
    "vertex_key_config.extra_params.*",
  ],
};

describe("the shape of a key's blocks", () => {
  it("accepts what the schema describes, at every depth", () => {
    expect(
      keyConfigProblem(SCHEMA, {
        vertex_key_config: {
          region: "me-central2",
          auth_credentials: '{"type":"service_account"}',
          force_single_region: true,
          scopes: ["a", "b"],
          aws_workload_identity: {
            audience: "pool",
            token_lifetime_seconds: 900,
          },
          extra_params: { resource: "x" },
        },
        use_anthropic_endpoints: false,
      }),
    ).toBeUndefined();
  });

  it.each([
    [{ vertex_key_config: "x" }, "vertex_key_config must be a group of fields"],
    [
      { vertex_key_config: { region: 5 } },
      "vertex_key_config.region must be text",
    ],
    [
      { vertex_key_config: { force_single_region: "yes" } },
      "vertex_key_config.force_single_region must be true or false",
    ],
    [
      { vertex_key_config: { scopes: "a" } },
      "vertex_key_config.scopes must be a list",
    ],
    [
      { vertex_key_config: { scopes: ["a", 2] } },
      "vertex_key_config.scopes[] must be text",
    ],
    [
      {
        vertex_key_config: {
          aws_workload_identity: { token_lifetime_seconds: 1.5 },
        },
      },
      "vertex_key_config.aws_workload_identity.token_lifetime_seconds must be a whole number",
    ],
    [
      { vertex_key_config: { nope: true } },
      "vertex_key_config.nope is not a field of this provider's key",
    ],
    [
      { vertex_key_config: { extra_params: { resource: "vault.kv/x" } } },
      "vertex_key_config.extra_params.resource must be the value itself, not a reference",
    ],
    [
      { vertex_key_config: { scopes: ["env.SECRET"] } },
      "vertex_key_config.scopes[] must be the value itself, not a reference",
    ],
  ])("names what is wrong with %j", (config, problem) => {
    expect(keyConfigProblem(SCHEMA, config)).toBe(problem);
  });

  it("refuses a field whose type it does not know how to check", () => {
    expect(
      keyConfigProblem(
        { type: "object", properties: { odd: { type: "null" } } },
        { odd: null },
      ),
    ).toBe("odd cannot be set here");
  });
});

describe("a key for the audit log", () => {
  const key = {
    id: "k1",
    name: "main",
    maskedValue: "sk-a****wxyz",
    models: ["*"],
    weight: 1,
    isEnabled: true,
    status: "success",
    statusMessage: "",
    config: {
      vertex_key_config: {
        region: "me-central2",
        auth_credentials: "abcd****wxyz",
        extra_params: { a: "aaaa****", b: "bbbb****" },
      },
    },
  };

  it("blanks every field the kind names as secret, and drops the masked value", () => {
    expect(keyForAudit(key, KIND)).toEqual({
      id: "k1",
      name: "main",
      models: ["*"],
      weight: 1,
      isEnabled: true,
      status: "success",
      statusMessage: "",
      config: {
        vertex_key_config: {
          region: "me-central2",
          auth_credentials: "[redacted]",
          extra_params: { a: "[redacted]", b: "[redacted]" },
        },
      },
    });
  });

  it("keeps none of the blocks when nothing says which fields are secret", () => {
    expect(keyForAudit(key, undefined)).toMatchObject({ config: {} });
  });

  it("is null for a key that is not there", () => {
    expect(keyForAudit(undefined, KIND)).toBeNull();
  });
});

describe("the blocks of a kind", () => {
  it("leaves out what the kind does not describe", () => {
    expect(
      configOfKind(
        {
          vertex_key_config: { region: "x" },
          use_openai_endpoints: false,
          blacklisted_models: [],
        },
        KIND,
      ),
    ).toEqual({ vertex_key_config: { region: "x" } });
    expect(configOfKind({ vertex_key_config: {} }, undefined)).toEqual({});
  });
});

describe("a description shown to staff", () => {
  it.each([
    ["Ollama server base URL (can use env. prefix)", "Ollama server base URL"],
    [
      "Token endpoint, absolute https URL (plain http is accepted for loopback hosts only; can use env. prefix)",
      "Token endpoint, absolute https URL (plain http is accepted for loopback hosts only)",
    ],
    ["Region of the bucket", "Region of the bucket"],
  ])("does not say a value can be a reference: %s", (written, shown) => {
    const cleaned = withoutReferenceHints({
      type: "object",
      properties: {
        block: {
          type: "object",
          description: written,
          properties: { field: { type: "string", description: written } },
        },
        list: {
          type: "array",
          items: { type: "string", description: written },
        },
      },
    });
    expect(cleaned.properties?.block?.description).toBe(shown);
    expect(cleaned.properties?.block?.properties?.field?.description).toBe(
      shown,
    );
    expect(cleaned.properties?.list?.items?.description).toBe(shown);
  });
});
