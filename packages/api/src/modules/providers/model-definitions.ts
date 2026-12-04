import { getGateway } from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { getProviderKinds } from "./kinds";
import { viaGateway } from "./via-gateway";

import type { DefineProviderModelInput } from "../../schema";
import type {
  GatewayClient,
  GatewayDatasheetEntry,
} from "@workspace/gateway-client/server";

/**
 * What the gateway's datasheet says about a provider's models, and the
 * definitions staff give for the models it does not know (ADR 0021).
 *
 * The gateway refuses a request to a model with no datasheet row as unpriced,
 * whatever price we hold for it. A provider of our own has no rows at all, and
 * a built-in provider's newest model may not have one yet. A definition states
 * what the datasheet would have said; it carries no price. It lives in the
 * gateway, as a provider and its keys do: this module writes it through and
 * reads it back.
 */

/** Where a model stands with the gateway's datasheet. */
export type ModelDefinitionState =
  /** The synced datasheet has it: nothing to define. */
  | "known"
  /** Staff defined it. */
  | "defined"
  /** The provider lists it and the datasheet has no row: requests are refused. */
  | "undefined";

export interface ProviderModel {
  model: string;
  state: ModelDefinitionState;
  /** Whether the provider's own model list has it. */
  isListed: boolean;
  mode: string | null;
  contextLength: number | null;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  inputModalities: string[];
  outputModalities: string[];
}

const numberOf = (value: unknown) => (typeof value === "number" ? value : null);

const textsOf = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

const architectureOf = (row: Record<string, unknown> | null) => {
  const architecture = row?.architecture;
  return typeof architecture === "object" && architecture !== null
    ? (architecture as Record<string, unknown>)
    : {};
};

const modelOf = (
  entry: GatewayDatasheetEntry,
  isListed: boolean,
): ProviderModel => ({
  model: entry.model,
  state: entry.isCustom ? "defined" : "known",
  isListed,
  mode: entry.mode || null,
  contextLength: numberOf(entry.effective?.context_length),
  maxInputTokens: numberOf(entry.effective?.max_input_tokens),
  maxOutputTokens: numberOf(entry.effective?.max_output_tokens),
  inputModalities: textsOf(architectureOf(entry.effective).input_modalities),
  outputModalities: textsOf(architectureOf(entry.effective).output_modalities),
});

const sameModel = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/**
 * A provider's models: those it lists and those the datasheet has for it, with
 * where each stands. The undefined ones come first: they are what needs doing.
 */
export const listProviderModels = async (
  provider: string,
  gateway: GatewayClient = getGateway(),
): Promise<ProviderModel[]> => {
  const [entries, listed] = await viaGateway(() =>
    Promise.all([gateway.listDatasheetEntries(provider), gateway.listModels()]),
  );
  const listedNames = listed
    .filter((model) => model.provider === provider)
    .map((model) => model.name);
  // a model has one row per mode; staff define one, and the first is what the list shows
  const byModel = new Map<string, GatewayDatasheetEntry>();
  for (const entry of entries) {
    const key = entry.model.toLowerCase();
    if (!byModel.has(key)) {
      byModel.set(key, entry);
    }
  }
  const models = [
    ...[...byModel.values()].map((entry) =>
      modelOf(
        entry,
        listedNames.some((name) => sameModel(name, entry.model)),
      ),
    ),
    ...listedNames
      .filter((name) => !byModel.has(name.toLowerCase()))
      .map((name): ProviderModel => ({
        model: name,
        state: "undefined",
        isListed: true,
        mode: null,
        contextLength: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        inputModalities: [],
        outputModalities: [],
      })),
  ];
  const order = { undefined: 0, defined: 1, known: 2 } as const;
  return models.sort(
    (left, right) =>
      order[left.state] - order[right.state] ||
      left.model.localeCompare(right.model),
  );
};

/** A model's custom rows in the datasheet, one per mode it was defined under. */
const customRowsOf = async (
  provider: string,
  model: string,
  gateway: GatewayClient,
) =>
  (await viaGateway(() => gateway.listDatasheetEntries(provider))).filter(
    (entry) => entry.isCustom && sameModel(entry.model, model),
  );

const forAudit = (entries: GatewayDatasheetEntry[]) =>
  entries.length > 0 ? entries.map((entry) => modelOf(entry, true)) : null;

export interface ModelDefinitionChange {
  audit: { before: unknown; after: unknown };
}

/**
 * Defines a model the datasheet does not know, or changes its definition. A
 * model is priced under one mode: defining it under another replaces the old
 * row, so it never has two.
 */
export const defineProviderModel = async (
  provider: string,
  input: DefineProviderModelInput,
  gateway: GatewayClient = getGateway(),
): Promise<ModelDefinitionChange> => {
  const kinds = await getProviderKinds(gateway);
  if (!kinds.modelModes.includes(input.mode)) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "admin:providers.accounts.error.refused",
      message: `mode must be one of: ${kinds.modelModes.join(", ")}`,
    });
  }
  const before = await customRowsOf(provider, input.model, gateway);
  await viaGateway(async () => {
    await gateway.saveCustomModel({ provider, ...input });
    for (const row of before.filter((entry) => entry.mode !== input.mode)) {
      for (const id of row.overrideIds) {
        await gateway.deleteDatasheetOverride(id);
      }
    }
  });
  return {
    audit: {
      before: forAudit(before),
      after: forAudit(await customRowsOf(provider, input.model, gateway)),
    },
  };
};

/** Removes a model's definition. Requests to it are refused as unpriced from then on. */
export const removeProviderModelDefinition = async (
  provider: string,
  model: string,
  gateway: GatewayClient = getGateway(),
): Promise<ModelDefinitionChange> => {
  const before = await customRowsOf(provider, model, gateway);
  if (before.length === 0) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.notFound",
    });
  }
  await viaGateway(async () => {
    for (const id of before.flatMap((entry) => entry.overrideIds)) {
      await gateway.deleteDatasheetOverride(id);
    }
  });
  return { audit: { before: forAudit(before), after: null } };
};

/**
 * Removes every definition of a provider, before the provider itself goes:
 * the gateway deletes a provider's keys with it but keeps its datasheet rows.
 * Returns the names of the models that lost their definition.
 */
export const removeProviderModelDefinitions = async (
  provider: string,
  gateway: GatewayClient = getGateway(),
): Promise<string[]> => {
  const custom = (
    await viaGateway(() => gateway.listDatasheetEntries(provider))
  ).filter((entry) => entry.isCustom);
  await viaGateway(async () => {
    for (const id of custom.flatMap((entry) => entry.overrideIds)) {
      await gateway.deleteDatasheetOverride(id);
    }
  });
  return [...new Set(custom.map((entry) => entry.model))];
};
