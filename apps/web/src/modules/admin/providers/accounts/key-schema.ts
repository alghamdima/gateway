/**
 * How the key form reads the gateway's description of a provider's key
 * (ADR 0021). Nothing here names a provider or a field: the form is drawn
 * from the schema, so a provider the gateway gains gets its form by itself.
 */

/** One node of a key schema: the JSON Schema keywords the gateway keeps. */
export interface KeySchemaNode {
  type?: string;
  description?: string;
  properties?: Record<string, KeySchemaNode>;
  /** The order of `properties` as the gateway wrote them. */
  "x-order"?: string[];
  required?: string[];
  enum?: string[];
  items?: KeySchemaNode;
  additionalProperties?: boolean | KeySchemaNode;
}

/** What the form draws for a node. */
export type FieldKind =
  | "text"
  | "choice"
  | "switch"
  | "number"
  | "list"
  | "group"
  | "unsupported";

export const fieldKindOf = (node: KeySchemaNode): FieldKind => {
  switch (node.type) {
    case "string": {
      return node.enum ? "choice" : "text";
    }
    case "boolean": {
      return "switch";
    }
    case "integer":
    case "number": {
      return "number";
    }
    case "array": {
      // a list of texts is typed on one line; a list of groups is not drawn
      return node.items?.type === "string" ? "list" : "unsupported";
    }
    case "object": {
      return node.properties ? "group" : "unsupported";
    }
    default: {
      return "unsupported";
    }
  }
};

/** A node's fields in the order the gateway wrote them. */
export const fieldsOf = (node: KeySchemaNode): [string, KeySchemaNode][] => {
  const properties = node.properties ?? {};
  const names = node["x-order"] ?? Object.keys(properties);
  return names.flatMap((name) => {
    const property = properties[name];
    return property ? [[name, property]] : [];
  });
};

/** "client_secret" reads "Client secret"; a block's "_key_config" ending is dropped. */
export const labelOf = (name: string) => {
  const words = name.replace(/_key_config$/, "").replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Whether the gateway never shows this field again once saved. */
export const isSecretField = (
  secretFields: readonly string[],
  path: readonly string[],
) => secretFields.includes(path.join("."));

/** The paths under a node that the form cannot draw, for the note that says so. */
export const undrawnFieldsOf = (
  node: KeySchemaNode,
  path: readonly string[] = [],
): string[] =>
  fieldsOf(node).flatMap(([name, property]) => {
    const kind = fieldKindOf(property);
    if (kind === "group") {
      return undrawnFieldsOf(property, [...path, name]);
    }
    return kind === "unsupported" ? [[...path, name].join(".")] : [];
  });
