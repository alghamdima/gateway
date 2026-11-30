import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { isGatewayReference } from "../../schema";

import type {
  GatewayProviderKeyDetails,
  GatewayProviderKind,
  KeySchemaNode,
} from "@workspace/gateway-client/server";

/**
 * A key's blocks against its provider's kind (ADR 0021): the shape staff may
 * send, what our audit log may keep, and which blocks are the key's own. Pure
 * functions over the gateway's description; nothing here knows a provider.
 */

/** The gateway's hint for its own config file. A value staff type is never a reference. */
// written "(can use env. prefix)" or, inside another bracket, "; can use env. prefix"
const REFERENCE_HINT = /\s*\(can use env\. prefix\)|;\s*can use env\. prefix/gi;

export const withoutReferenceHints = (node: KeySchemaNode): KeySchemaNode => ({
  ...node,
  ...(node.description === undefined
    ? {}
    : { description: node.description.replace(REFERENCE_HINT, "") }),
  ...(node.properties === undefined
    ? {}
    : {
        properties: Object.fromEntries(
          Object.entries(node.properties).map(([name, property]) => [
            name,
            withoutReferenceHints(property),
          ]),
        ),
      }),
  ...(node.items === undefined
    ? {}
    : { items: withoutReferenceHints(node.items) }),
  ...(typeof node.additionalProperties === "object"
    ? { additionalProperties: withoutReferenceHints(node.additionalProperties) }
    : {}),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const at = (path: string, name: string) => (path ? `${path}.${name}` : name);

/**
 * What is wrong with the shape of a value against a node of the key schema, or
 * undefined. Names and types only: which fields are required, and the rules
 * between fields, are the gateway's to judge, and it names the field when it
 * refuses. The shape is checked here because it is what keeps a typed value a
 * value: a text field must be text, never an object the gateway could read as
 * a reference to one of its own secrets.
 */
export const keyConfigProblem = (
  node: KeySchemaNode,
  value: unknown,
  path = "",
): string | undefined => {
  switch (node.type) {
    case "string": {
      if (typeof value !== "string") {
        return `${path} must be text`;
      }
      return isGatewayReference(value)
        ? `${path} must be the value itself, not a reference`
        : undefined;
    }
    case "boolean": {
      return typeof value === "boolean"
        ? undefined
        : `${path} must be true or false`;
    }
    case "integer": {
      return Number.isInteger(value)
        ? undefined
        : `${path} must be a whole number`;
    }
    case "number": {
      return typeof value === "number" && Number.isFinite(value)
        ? undefined
        : `${path} must be a number`;
    }
    case "array": {
      if (!Array.isArray(value)) {
        return `${path} must be a list`;
      }
      const items = node.items ?? {};
      return value
        .map((item) => keyConfigProblem(items, item, `${path}[]`))
        .find(Boolean);
    }
    case "object": {
      if (!isRecord(value)) {
        return `${path || "config"} must be a group of fields`;
      }
      return Object.entries(value)
        .map(([name, field]) => {
          const property =
            node.properties?.[name] ??
            (typeof node.additionalProperties === "object"
              ? node.additionalProperties
              : undefined);
          return property
            ? keyConfigProblem(property, field, at(path, name))
            : `${at(path, name)} is not a field of this provider's key`;
        })
        .find(Boolean);
    }
    default: {
      return `${path} cannot be set here`;
    }
  }
};

/** Refuses a key's blocks that do not have the shape the provider's kind describes. */
export const assertKeyConfig = (
  kind: GatewayProviderKind | undefined,
  config: Record<string, unknown> | undefined,
) => {
  if (config === undefined) {
    return;
  }
  const problem = kind
    ? keyConfigProblem(kind.keySchema, config)
    : "the gateway does not know this provider";
  if (problem) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "admin:providers.accounts.error.refused",
      message: problem,
    });
  }
};

const REDACTED = "[redacted]";

const blank = (node: unknown, segments: string[]): unknown => {
  const [segment, ...rest] = segments;
  if (segment === undefined) {
    return node === undefined || node === null || node === "" ? node : REDACTED;
  }
  if (Array.isArray(node)) {
    return node.map((item) => blank(item, segments));
  }
  if (!isRecord(node)) {
    return node;
  }
  return Object.fromEntries(
    Object.entries(node).map(([name, value]) => [
      name,
      segment === "*" || segment === name ? blank(value, rest) : value,
    ]),
  );
};

/**
 * A key as our audit log may keep it: what the gateway showed, with every
 * field its kind names as secret blanked whole. The gateway's own mask still
 * shows the first and last characters, which is more than a log needs.
 */
export const keyForAudit = (
  key: GatewayProviderKeyDetails | undefined,
  kind: GatewayProviderKind | undefined,
) => {
  if (!key) {
    return null;
  }
  const { maskedValue: _masked, config, ...shown } = key;
  // with no kind nothing says which fields are secret: keep none of the blocks
  const blocks = kind
    ? kind.secretFields.reduce<unknown>(
        (kept, path) => blank(kept, path.split(".")),
        config,
      )
    : {};
  return { ...shown, config: blocks };
};

/** Only the blocks the kind describes: the gateway also answers with switches of other providers. */
export const configOfKind = (
  config: Record<string, unknown>,
  kind: GatewayProviderKind | undefined,
) =>
  Object.fromEntries(
    Object.entries(config).filter(
      ([name]) => kind?.keySchema.properties?.[name] !== undefined,
    ),
  );
