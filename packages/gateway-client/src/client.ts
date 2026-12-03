/**
 * A client for the parts of the gateway's governance API the control plane
 * uses: one customer per organization, one virtual key per dashboard key
 * (docs/platform/adr/0004-key-model.md).
 */

export const LIMIT_RESETS = ["daily", "weekly", "monthly"] as const;
export type LimitReset = (typeof LIMIT_RESETS)[number];

export interface GatewayClientOptions {
  url: string;
  username?: string;
  password?: string;
  /** Per request. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface CreateVirtualKeyInput {
  name: string;
  /** The team of the key's workspace (docs/platform/plans/workspaces.md); the team belongs to the organization's customer. */
  teamId: string;
  expiresAt?: Date | null;
  /** Default: everything. */
  access?: VirtualKeyAccess;
}

export interface UpdateVirtualKeyInput {
  name?: string;
  isActive?: boolean;
  /**
   * A new expiry, which the gateway requires to be in the future. Only the
   * platform's maximum key lifetime shortens a key's expiry (ADMIN-12); a
   * customer can never change it (KEYS-03).
   */
  expiresAt?: Date;
}

export interface CreatedVirtualKey {
  id: string;
  /** The key itself. Returned once; never store it. */
  value: string;
}

/** The gateway answered with an error status, or could not be reached. */
/** What an inference route answered a customer's call (`asKey`). */
export interface GatewayKeyAnswer {
  status: number;
  body: unknown;
  /** The gateway's id of the request: the ledger's reference for what it is charged. */
  requestId: string;
}

/** How long an inference call made for a customer may take: a batch's create uploads it whole. */
const INFERENCE_TIMEOUT_MS = 300_000;

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

/** One model the gateway can serve, from its catalog. Costs are USD per token. */
export interface GatewayModel {
  name: string;
  provider: string;
  /** With a key filter: the provider keys among them that serve the model. */
  accessible_by_keys?: string[];
  /** Unix seconds: when the provider says it created the model; absent when it gave no time. */
  created?: number;
  /** What the provider's own list of models says; each absent when it did not say. */
  display_name?: string;
  description?: string;
  /** The retirement date the provider announced, as it wrote it. */
  shutdown_date?: string;
  context_length?: number;
  max_input_tokens?: number;
  max_output_tokens?: number;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_creation_input_token_cost?: number;
  cache_read_input_token_cost?: number;
  architecture?: {
    modality?: string;
    tokenizer?: string;
    instruct_type?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
  is_deprecated?: boolean;
  /** Present when a gateway pricing override changes a cost: the cost actually charged. */
  overridden_pricing?: {
    input_cost_per_token?: number;
    output_cost_per_token?: number;
    cache_creation_input_token_cost?: number;
    cache_read_input_token_cost?: number;
  };
}

/**
 * Whether the gateway's model list shows anything its datasheet would have
 * given this model. A model with none of it may have no datasheet row at all,
 * and a model without a row is refused as unpriced (ADR 0021).
 */
export const hasDatasheetFacts = (model: GatewayModel) =>
  model.context_length !== undefined ||
  model.max_input_tokens !== undefined ||
  model.max_output_tokens !== undefined ||
  model.input_cost_per_token !== undefined ||
  model.output_cost_per_token !== undefined;

/** One request as the gateway logged it; content is never stored (ADR 0014). */
export interface GatewayLog {
  id: string;
  customer_id?: string | null;
  virtual_key_id?: string | null;
  provider?: string;
  model?: string;
  status?: string;
  stop_reason?: string | null;
  stream?: boolean;
  /** Milliseconds, request received to response finished. */
  latency?: number;
  /** Milliseconds the provider took (with its retries): the generation time. */
  upstream_latency?: number | null;
  /** Milliseconds the gateway itself took. */
  overhead_latency?: number | null;
  /** Streams only: milliseconds from the request to the first chunk. */
  time_to_first_token?: number | null;
  session_id?: string | null;
  service_tier?: string | null;
  /** The provider's usage, as the gateway normalized it; never content. */
  token_usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: {
      cached_read_tokens?: number;
      cached_write_tokens?: number;
    } | null;
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  } | null;
  timestamp?: string;
}

/** One UTC day of an organization's requests, from the gateway's log. */
export interface GatewayGenerationDay {
  /** YYYY-MM-DD, UTC. */
  day: string;
  /** Client requests that reached the model step, once each however many attempts they took. */
  generations: number;
  /** Generations no attempt of which succeeded. */
  failed: number;
  /** Requests refused before any provider was called. */
  refused: number;
}

/** Milliseconds: an average and two percentiles; zero when nothing was measured. */
export interface GatewayLatencySummary {
  avg: number;
  p50: number;
  p90: number;
}

/**
 * One endpoint's attempts in one UTC hour, as the gateway counted them from
 * its log (`GET /api/logs/endpoints/hourly`). An endpoint is the provider, the
 * model, the provider key that carried the call and the service tier.
 */
export interface GatewayEndpointHour {
  /** The start of the hour, RFC 3339, UTC. */
  hour: string;
  provider: string;
  model: string;
  /** "" for a keyless provider. */
  key_id: string;
  /** "" when the provider reported none. */
  service_tier: string;
  /** Calls that reached the provider and ended. */
  attempts: number;
  succeeded: number;
  streamed: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cached_read_tokens: number;
  /** Model page stage 8: answered calls that made a tool call, and how many were malformed. */
  tool_calls_checked?: number;
  tool_calls_invalid?: number;
  /** Answered calls that asked for JSON, and how many replies did not parse. */
  structured_checked?: number;
  structured_invalid?: number;
  input_cost_usd: number;
  output_cost_usd: number;
  cost_usd: number;
  /** Histograms over the answered calls: one count per bucket. */
  latency_ms: number[];
  time_to_first_token_ms: number[];
  throughput_tokens_per_second: number[];
}

/** Every endpoint's hours in a window, with the upper bounds of the histogram buckets. */
export interface GatewayEndpointStats {
  bounds: {
    latency_ms: number[];
    throughput_tokens_per_second: number[];
  };
  hours: GatewayEndpointHour[];
  /** Model page stage 8: each app's answered calls per model and hour; absent from an older gateway. */
  apps?: GatewayAppHour[];
}

/**
 * One app's answered calls on one provider's model in one UTC hour. The app
 * is the origin of the caller's HTTP-Referer, cut to scheme and host by the
 * gateway; `title` is one X-Title it sent in that hour, a suggestion only.
 */
export interface GatewayAppHour {
  hour: string;
  provider: string;
  model: string;
  origin: string;
  title: string;
  requests: number;
  tokens: number;
}

/**
 * One gateway customer's requests over a window (the gateway's
 * GET /api/logs/generations/summary, ours): generations counted once each,
 * refusals apart by reason, timings of the successful generations.
 */
export interface GatewayGenerationSummary {
  by_day: GatewayGenerationDay[];
  by_model: { provider: string; model: string; generations: number }[];
  by_virtual_key: { virtual_key_id: string; generations: number }[];
  refusals: {
    limit_source: string;
    reason: string;
    status_code: number;
    requests: number;
  }[];
  timings: {
    measured: number;
    streamed: number;
    /** Streams: to the first chunk; otherwise the whole latency. */
    time_to_first_token_ms: GatewayLatencySummary;
    latency_ms: GatewayLatencySummary;
    generation_time_ms_avg: number;
    throughput_tokens_per_second_avg: number;
  };
}

/** One attempt of a request: the first, or a fallback. No content. */
export interface GatewayAttempt {
  id: string;
  parent_request_id?: string;
  fallback_index: number;
  timestamp: string;
  provider: string;
  model: string;
  /** "success", "error" or "cancelled". */
  status: string;
  /** The HTTP status the attempt ended with: 200 on success. */
  status_code?: number;
  error_type?: string;
  /** Set when the product refused the attempt (the API-08 contract). */
  limit_source?: string;
  reason?: string;
  stream: boolean;
  latency?: number;
  upstream_latency?: number;
  time_to_first_token?: number;
  customer_id?: string;
}

/**
 * One logged request as staff may see it: what happened, never what was said.
 * The gateway's row also carries the prompt and the answer; they are left out
 * where the row is read.
 */
export interface GatewayRequest {
  id: string;
  timestamp: string;
  status: string;
  provider: string;
  model: string;
  customerId: string | null;
  providerKeyName: string | null;
  isStream: boolean;
  latencyMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Provider cost in USD, before our fee. */
  costUsd: number | null;
  stopReason: string | null;
  /** The provider's or the gateway's error message, when the request failed. */
  error: string | null;
}

export interface GatewayRequestSearch {
  customerIds?: string[];
  status?: "success" | "error";
  limit: number;
  offset: number;
}

interface LogRowResponse {
  id?: string;
  timestamp?: string;
  status?: string;
  provider?: string;
  model?: string;
  customer_id?: string | null;
  selected_key_name?: string | null;
  stream?: boolean;
  latency?: number | null;
  token_usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  } | null;
  cost?: number | null;
  stop_reason?: string | null;
  error_details?: { error?: { message?: string } } | null;
}

/** What the gateway logged for one customer over a period. Cost is provider cost in USD. */
export interface CustomerCost {
  /** The gateway customer id, or "unassigned" for requests it could not attribute. */
  customerId: string;
  requests: number;
  costUsd: number;
}

interface RankingsResponse {
  rankings?: { id: string; total_requests?: number; total_cost?: number }[];
}

interface ModelDetailsResponse {
  models?: GatewayModel[];
  total?: number;
}

const MODEL_PAGE_SIZE = 500;

/**
 * What a virtual key may reach (docs/platform/adr/0015-data-policy.md):
 * everything, or only the listed provider keys. An empty list reaches
 * nothing: the gateway refuses every request of the key. `keyIds` of `["*"]`
 * is every key of the provider.
 *
 * An access policy narrows a provider further
 * (docs/platform/plans/governance-and-broadcast.md): `models` names the only
 * models it may serve, as that provider names them, and an empty list is none
 * of them; `isExcluded` is a provider the policy does not allow at all. A
 * provider left with no model stays on the key with every model blacklisted:
 * the gateway then starts nothing new on it, still lets the key read back
 * what it made there before, and answers that a guardrail refused, where a
 * provider missing from the list is the data policy's refusal
 * (apps/gateway/plugins/governance/utils.go, guardrailRefusal).
 */
export interface ProviderAccess {
  provider: string;
  keyIds: string[];
  models?: string[];
  isExcluded?: boolean;
}

export type VirtualKeyAccess =
  | { allowAll: true }
  | { allowAll: false; providers: ProviderAccess[] };

const accessBody = (access: VirtualKeyAccess) => ({
  allow_all_providers: access.allowAll,
  // sent without ids: the gateway replaces the key's whole list with these
  provider_configs: access.allowAll
    ? []
    : access.providers.map(({ provider, keyIds, models, isExcluded }) => ({
        provider,
        allowed_models: models ?? ["*"],
        // sent every time: a list the gateway is not told to empty would keep its last value
        blacklisted_models: isExcluded || models?.length === 0 ? ["*"] : [],
        key_ids: keyIds,
      })),
});

/** One provider key in the gateway, without its secret. */
export interface GatewayProviderKey {
  /** The gateway's key_id: what a virtual key's allowlist names. */
  id: string;
  name: string;
  provider: string;
  isEnabled: boolean;
}

interface ProviderKeyResponse {
  key_id?: string;
  name?: string;
  provider?: string;
  enabled?: boolean | null;
}

interface CustomerResponse {
  customer: { id: string };
}

interface TeamResponse {
  team: { id: string };
}

interface VirtualKeyResponse {
  virtual_key: { id: string; value: string };
}

/** A provider as the gateway holds it, with its keys. No secret is in here. */
export interface GatewayProvider {
  name: string;
  /** Set for a provider of our own that speaks another provider's protocol. */
  baseProvider: string | null;
  baseUrl: string | null;
  /** For a provider of our own: how it ends a stream. Null for a built-in provider. */
  stream: ProviderStreamEnding | null;
  status: string;
  keys: GatewayProviderKeyDetails[];
}

export interface GatewayProviderKeyDetails {
  id: string;
  name: string;
  /** The key as the gateway shows it: masked, never the secret itself. */
  maskedValue: string;
  models: string[];
  weight: number;
  isEnabled: boolean;
  /**
   * What the gateway found when it last listed the provider's models with this
   * key: "success", "list_models_failed", or "" when it has not tried.
   */
  status: string;
  /** The provider's own words when that failed. */
  statusMessage: string;
  /**
   * Everything else the key carries, by the gateway's field names: the blocks
   * some providers need (`azure_key_config`, ...). A secret in here is masked.
   */
  config: Record<string, unknown>;
}

/** One node of a key schema, in the JSON Schema keywords the gateway keeps. */
export interface KeySchemaNode {
  type?: string;
  description?: string;
  properties?: Record<string, KeySchemaNode>;
  /** The order of `properties` as the gateway's schema wrote them. */
  "x-order"?: string[];
  required?: string[];
  enum?: string[];
  items?: KeySchemaNode;
  default?: unknown;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  additionalProperties?: boolean | KeySchemaNode;
}

/** What one provider needs from a key, as the gateway says it (ADR 0021). */
export interface GatewayProviderKind {
  name: string;
  /** A provider of our own may be built on this one. */
  isCustomBase: boolean;
  /** A key may have no value: the credentials are in its blocks. */
  isKeyValueOptional: boolean;
  /** An object schema of the blocks a key of this provider accepts. */
  keySchema: KeySchemaNode;
  /** Dotted paths of the fields the gateway never shows again, "value" among them. */
  secretFields: string[];
}

export interface GatewayProviderKinds {
  providers: GatewayProviderKind[];
  /** The request types a provider of our own may allow. */
  customRequestTypes: string[];
  maxCustomNameLength: number;
  /** The modes a custom model may be defined under. */
  modelModes: string[];
}

interface ProviderKindsResponse {
  providers?: {
    name?: string;
    is_custom_base?: boolean;
    is_key_value_optional?: boolean;
    key_schema?: KeySchemaNode;
    secret_fields?: string[] | null;
  }[];
  custom_request_types?: string[] | null;
  max_custom_name_length?: number;
  model_modes?: string[] | null;
}

/** One limit a provider last reported for a model on a key (ADR 0023). */
export interface GatewayProviderLimit {
  /** What it counts, as the provider names it: requests, tokens, input-tokens, requests-day, ... */
  name: string;
  limit: number | null;
  remaining: number | null;
  resetsAt: string | null;
  /** The reset as the provider sent it, when it is not a time the gateway could read. */
  resetRaw: string | null;
  /** The lowest remaining seen in the window, the limit then, and when. */
  lowestRemaining: number | null;
  lowestLimit: number | null;
  lowestAt: string | null;
}

/** A kind of refusal a provider gave a key: a rate limit, an empty balance or spend cap, a refused key, or no access. */
export type GatewayProviderRefusalClass =
  | "rate_limit"
  | "quota"
  | "credential"
  | "access";

/** What the gateway knows of one provider key's limits and refusals (ADR 0023). */
export interface GatewayProviderKeyLimits {
  provider: string;
  keyId: string;
  /** Empty when the key is no longer configured. */
  keyName: string;
  models: {
    model: string;
    observedAt: string;
    /** False when the provider answered without reporting any limit. */
    reportsLimits: boolean;
    limits: GatewayProviderLimit[];
  }[];
  refusals: {
    class: GatewayProviderRefusalClass;
    inWindow: number;
    lastAt: string | null;
  }[];
}

export interface GatewayProviderLimits {
  /** How far back the lowest readings and the refusals reach. */
  windowMinutes: number;
  keys: GatewayProviderKeyLimits[];
}

interface ProviderLimitsResponse {
  window_minutes?: number;
  keys?: {
    provider?: string;
    key_id?: string;
    key_name?: string;
    models?: {
      model?: string;
      observed_at?: string;
      reports_limits?: boolean;
      limits?: {
        name?: string;
        limit?: number | null;
        remaining?: number | null;
        resets_at?: string | null;
        reset_raw?: string;
        lowest_remaining?: number | null;
        lowest_limit?: number | null;
        lowest_at?: string | null;
      }[];
    }[];
    refusals?: {
      class?: GatewayProviderRefusalClass;
      in_window?: number;
      last_at?: string | null;
    }[];
  }[];
}

/** How a provider of our own ends a stream, where it differs from its base provider. */
export interface ProviderStreamEnding {
  /** It ends after the finish reason, with no `data: [DONE]` line. */
  sendsNoDoneMarker: boolean;
  /**
   * Its usage arrives after the finish reason: keep reading for it. Without
   * this such a request is recorded with no tokens and no cost.
   */
  usageComesLast: boolean;
}

export interface NewGatewayProvider {
  name: string;
  /** With a base provider this is a provider of our own behind `baseUrl`. */
  baseProvider?: string;
  baseUrl?: string;
  stream?: ProviderStreamEnding;
}

export interface NewGatewayProviderKey {
  name: string;
  /** Empty for a provider whose credentials are in its key blocks. */
  value?: string;
  models?: string[];
  weight?: number;
  /** The provider's key blocks, by the gateway's field names. */
  config?: Record<string, unknown>;
}

/**
 * Only the fields named are changed; the gateway keeps the rest, the value
 * included. A block in `config` replaces that block: send a secret of it back
 * as it was read (masked) and the gateway keeps the stored one.
 */
export interface GatewayProviderKeyChange {
  name?: string;
  value?: string;
  models?: string[];
  weight?: number;
  isEnabled?: boolean;
  config?: Record<string, unknown>;
}

interface ProviderResponse {
  name?: string;
  provider_status?: string;
  network_config?: { base_url?: string };
  custom_provider_config?: {
    base_provider_type?: string;
    does_not_send_done_marker?: boolean;
    wait_for_usage?: boolean;
  } | null;
}

interface ProviderKeyDetailsResponse {
  id?: string;
  name?: string;
  value?: { value?: string };
  models?: string[] | null;
  weight?: number;
  enabled?: boolean;
  status?: string;
  description?: string;
  [field: string]: unknown;
}

/** The fields of a key that this client names itself; the rest is the key's `config`. */
const KEY_FIELDS_NAMED_HERE = new Set([
  "id",
  "name",
  "value",
  "models",
  "blacklisted_models",
  "weight",
  "enabled",
  "status",
  "description",
  "config_hash",
  // every key the platform adds may run batches (C8): set on each write, not read back as config
  "use_for_batch_api",
]);

/** The gateway answers a text field that may hold a reference as `{ value, type }`. */
const SECRET_VAR_FIELDS = new Set(["value", "type", "ref"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A key block as plain values: every `{ value, type }` becomes its value. */
const plainConfig = (node: unknown): unknown => {
  if (Array.isArray(node)) {
    return node.map(plainConfig);
  }
  if (!isRecord(node)) {
    return node;
  }
  const fields = Object.keys(node);
  if (
    typeof node.value === "string" &&
    fields.every((field) => SECRET_VAR_FIELDS.has(field))
  ) {
    return node.value;
  }
  return Object.fromEntries(
    fields.map((field) => [field, plainConfig(node[field])]),
  );
};

const toProviderKey = (
  key: ProviderKeyDetailsResponse,
): GatewayProviderKeyDetails => ({
  id: key.id ?? "",
  name: key.name ?? "",
  maskedValue: key.value?.value ?? "",
  models: key.models ?? [],
  weight: key.weight ?? 1,
  isEnabled: key.enabled ?? true,
  status: key.status ?? "",
  statusMessage: key.description ?? "",
  config: Object.fromEntries(
    Object.entries(key)
      .filter(([field]) => !KEY_FIELDS_NAMED_HERE.has(field))
      .map(([field, value]) => [field, plainConfig(value)]),
  ),
});

/**
 * The scopes the control plane prices at (docs/platform/adr/0018-model-price-table.md):
 * a provider's price, or one provider key's negotiated price.
 */
export type PricingOverrideScope =
  | { kind: "provider"; provider: string }
  | { kind: "provider_key"; providerKeyId: string };

/** A pricing override as the control plane writes it. Rates are USD per unit, by the gateway's field names. */
export interface PricingOverrideInput {
  name: string;
  scope: PricingOverrideScope;
  /** Exact model name; the gateway matches it in any casing. */
  model: string;
  /** Base request types (no stream variants): the gateway applies the patch to these only. */
  requestTypes: readonly string[];
  patch: Record<string, number>;
}

/** A pricing override as the gateway holds it, whoever wrote it. */
export interface GatewayPricingOverride {
  id: string;
  name: string;
  scopeKind: string;
  providerId: string | null;
  providerKeyId: string | null;
  matchType: string;
  pattern: string;
  requestTypes: string[];
  /** The patch as the gateway stored it: only the fields it knows survive. */
  patch: Record<string, number>;
}

interface PricingOverrideResponse {
  id?: string;
  name?: string;
  scope_kind?: string;
  provider_id?: string | null;
  provider_key_id?: string | null;
  match_type?: string;
  pattern?: string;
  request_types?: string[] | null;
  pricing_patch?: string;
}

const pricingOverrideBody = ({
  name,
  scope,
  model,
  requestTypes,
  patch,
}: PricingOverrideInput) => ({
  name,
  scope_kind: scope.kind,
  ...(scope.kind === "provider"
    ? { provider_id: scope.provider, provider_key_id: null }
    : { provider_key_id: scope.providerKeyId, provider_id: null }),
  user_id: null,
  virtual_key_id: null,
  match_type: "exact",
  pattern: model,
  request_types: [...requestTypes],
  patch,
});

const parsePatch = (raw: string | undefined): Record<string, number> => {
  if (!raw) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
};

const toPricingOverride = (
  row: PricingOverrideResponse,
): GatewayPricingOverride => ({
  id: row.id ?? "",
  name: row.name ?? "",
  scopeKind: row.scope_kind ?? "",
  providerId: row.provider_id ?? null,
  providerKeyId: row.provider_key_id ?? null,
  matchType: row.match_type ?? "",
  pattern: row.pattern ?? "",
  requestTypes: row.request_types ?? [],
  patch: parsePatch(row.pricing_patch),
});

/**
 * One row of the gateway's datasheet: the upstream price list as synced
 * (`upstream`) and after the gateway's own edits (`effective`, what it
 * charges absent a pricing override). Cost fields are USD per unit, by the
 * datasheet's names.
 */
export interface GatewayDatasheetEntry {
  provider: string;
  model: string;
  mode: string;
  /** A row staff defined, for a model the synced datasheet does not have. */
  isCustom: boolean;
  upstream: Record<string, unknown> | null;
  effective: Record<string, unknown> | null;
  /** The datasheet overrides on this row; deleting the one of a custom row removes the row. */
  overrideIds: string[];
}

/**
 * What the datasheet would say about a model it does not know (ADR 0021): how
 * requests to it are priced (`mode`), and its limits and modalities. No cost:
 * prices are the control plane's and go out as pricing overrides.
 */
export interface CustomModelDefinition {
  provider: string;
  model: string;
  mode: string;
  contextLength?: number;
  maxInputTokens?: number;
  maxOutputTokens: number;
  inputModalities: string[];
  outputModalities: string[];
}

interface DatasheetPageResponse {
  entries?: {
    provider?: string;
    model?: string;
    mode?: string;
    is_custom?: boolean;
    upstream?: Record<string, unknown> | null;
    effective?: Record<string, unknown> | null;
    overrides?: { id?: string }[] | null;
  }[];
  total_count?: number;
}

const DATASHEET_PAGE_SIZE = 500;

export const createGatewayClient = ({
  url,
  username,
  password,
  timeoutMs = 10_000,
  fetch: fetchImpl = fetch,
}: GatewayClientOptions) => {
  const base = url.replace(/\/+$/, "");
  const authorization =
    username && password
      ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
      : undefined;

  const call = async <T>(
    method: string,
    path: string,
    body?: unknown,
    { allowNotFound = false } = {},
  ): Promise<T | undefined> => {
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GatewayError(
        `gateway ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (allowNotFound && response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      // the body names the problem; it never carries a key value on an error
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new GatewayError(
        `gateway ${method} ${path} answered ${response.status}: ${detail}`,
        response.status,
      );
    }
    return (await response.json()) as T;
  };

  return {
    /** The gateway generates the id; the caller records which organization it is. */
    createCustomer: async (name: string) => {
      const created = await call<CustomerResponse>(
        "POST",
        "/api/governance/customers",
        { name },
      );
      if (!created?.customer.id) {
        throw new GatewayError("gateway created a customer without an id");
      }
      return { id: created.customer.id };
    },

    /**
     * A workspace's team (docs/platform/plans/workspaces.md), under the
     * organization's customer, so its keys still reach who pays. No gateway
     * budget: the workspace's budgets are enforced on what the ledger charges.
     */
    createTeam: async (name: string, customerId: string) => {
      const created = await call<TeamResponse>(
        "POST",
        "/api/governance/teams",
        { name, customer_id: customerId },
      );
      if (!created?.team.id) {
        throw new GatewayError("gateway created a team without an id");
      }
      return { id: created.team.id };
    },

    /** A team that is already gone counts as deleted. */
    deleteTeam: async (id: string) => {
      await call(
        "DELETE",
        `/api/governance/teams/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /** A customer that is already gone counts as deleted. */
    deleteCustomer: async (id: string) => {
      await call(
        "DELETE",
        `/api/governance/customers/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /**
     * Every model of what `access` allows (by default every provider the
     * gateway has), and no gateway budget: the prepaid balance and the key's
     * spending limit are both enforced on what the ledger charges
     * (docs/platform/adr/0013-key-limits-in-the-ledger.md).
     */
    createVirtualKey: async ({
      name,
      teamId,
      expiresAt,
      access = { allowAll: true },
    }: CreateVirtualKeyInput): Promise<CreatedVirtualKey> => {
      const created = await call<VirtualKeyResponse>(
        "POST",
        "/api/governance/virtual-keys",
        {
          name,
          team_id: teamId,
          ...accessBody(access),
          is_active: true,
          ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
        },
      );
      const key = created?.virtual_key;
      if (!key?.id || !key.value) {
        throw new GatewayError(
          "gateway created a virtual key without an id or value",
        );
      }
      return { id: key.id, value: key.value };
    },

    updateVirtualKey: async (id: string, input: UpdateVirtualKeyInput) => {
      await call(
        "PUT",
        `/api/governance/virtual-keys/${encodeURIComponent(id)}`,
        {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.isActive === undefined
            ? {}
            : { is_active: input.isActive }),
          ...(input.expiresAt === undefined
            ? {}
            : { expires_at: input.expiresAt.toISOString() }),
        },
      );
    },

    /**
     * Moves a key to a team: the gateway takes it off its customer, as a key
     * belongs to one team or one customer. The team's customer pays, as before.
     */
    moveVirtualKeyToTeam: async (id: string, teamId: string) => {
      await call(
        "PUT",
        `/api/governance/virtual-keys/${encodeURIComponent(id)}`,
        { team_id: teamId },
      );
    },

    /** Replaces what the key may reach. A key that is gone is an error. */
    setVirtualKeyAccess: async (id: string, access: VirtualKeyAccess) => {
      await call(
        "PUT",
        `/api/governance/virtual-keys/${encodeURIComponent(id)}`,
        accessBody(access),
      );
    },

    /** The gateway's log of one request, or undefined when it has none (or it expired). */
    getLog: async (id: string): Promise<GatewayLog | undefined> =>
      call<GatewayLog>(
        "GET",
        `/api/logs/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      ),

    /**
     * One customer's generations, refusals and timings in [from, to),
     * optionally narrowed to some of its keys (a member's own; an empty list
     * counts nothing) or to one team (a workspace), as each request recorded
     * them (SPEC B2).
     */
    getGenerationSummary: async (
      customerId: string,
      from: Date,
      to: Date,
      narrow: {
        virtualKeyIds?: string[];
        teamId?: string;
        /** The zone the days are counted in, as seconds ahead of UTC (Lemru: the platform's). */
        utcOffsetSeconds?: number;
      } = {},
    ): Promise<GatewayGenerationSummary> => {
      const query = new URLSearchParams({
        customer_id: customerId,
        start_time: from.toISOString(),
        end_time: to.toISOString(),
      });
      if (narrow.virtualKeyIds) {
        query.set("virtual_key_ids", narrow.virtualKeyIds.join(","));
      }
      if (narrow.teamId) {
        query.set("team_id", narrow.teamId);
      }
      if (narrow.utcOffsetSeconds) {
        query.set("utc_offset", String(Math.round(narrow.utcOffsetSeconds)));
      }
      const summary = await call<GatewayGenerationSummary>(
        "GET",
        `/api/logs/generations/summary?${query.toString()}`,
        undefined,
      );
      if (!summary) {
        throw new GatewayError("The gateway returned no summary.", 502);
      }
      return summary;
    },

    /**
     * Every endpoint's attempts in [from, to) by UTC hour. Both must be on the
     * hour, so no hour comes back in part; at most 31 days apart.
     */
    getEndpointStats: async (
      from: Date,
      to: Date,
    ): Promise<GatewayEndpointStats> => {
      const query = new URLSearchParams({
        start_time: from.toISOString(),
        end_time: to.toISOString(),
      });
      const stats = await call<GatewayEndpointStats>(
        "GET",
        `/api/logs/endpoints/hourly?${query.toString()}`,
        undefined,
      );
      if (!stats) {
        throw new GatewayError("The gateway returned no statistics.", 502);
      }
      return {
        bounds: stats.bounds,
        hours: stats.hours ?? [],
        apps: stats.apps ?? [],
      };
    },

    /** A request's attempts, first then fallbacks; empty once its log has expired. */
    getAttempts: async (id: string): Promise<GatewayAttempt[]> => {
      const result = await call<{ attempts?: GatewayAttempt[] | null }>(
        "GET",
        `/api/logs/generations/${encodeURIComponent(id)}/attempts`,
        undefined,
      );
      return result?.attempts ?? [];
    },

    /**
     * Logged requests, newest first. Only the fields named here are passed on:
     * the gateway's rows hold the prompt and the answer, and neither leaves
     * this function.
     */
    searchRequests: async ({
      customerIds,
      status,
      limit,
      offset,
    }: GatewayRequestSearch): Promise<{
      requests: GatewayRequest[];
      total: number;
    }> => {
      const query = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        sort_by: "timestamp",
        order: "desc",
      });
      if (customerIds?.length) {
        query.set("customer_ids", customerIds.join(","));
      }
      if (status) {
        query.set("status", status);
      }
      const result = await call<{
        logs?: LogRowResponse[] | null;
        pagination?: { total_count?: number };
      }>("GET", `/api/logs?${query.toString()}`, undefined);
      return {
        requests: (result?.logs ?? []).map((row) => ({
          id: row.id ?? "",
          timestamp: row.timestamp ?? "",
          status: row.status ?? "",
          provider: row.provider ?? "",
          model: row.model ?? "",
          customerId: row.customer_id || null,
          providerKeyName: row.selected_key_name || null,
          isStream: row.stream ?? false,
          latencyMs: row.latency ?? null,
          promptTokens: row.token_usage?.prompt_tokens ?? null,
          completionTokens: row.token_usage?.completion_tokens ?? null,
          costUsd: row.cost ?? null,
          stopReason: row.stop_reason || null,
          error: row.error_details?.error?.message ?? null,
        })),
        total: result?.pagination?.total_count ?? 0,
      };
    },

    /** Logged requests and provider cost per customer, from `from` up to `to`. */
    getCustomerCosts: async (from: Date, to: Date): Promise<CustomerCost[]> => {
      const query = new URLSearchParams({
        dimension: "customer",
        start_time: from.toISOString(),
        end_time: to.toISOString(),
        // the gateway returns 100 rows unless asked for all
        all: "true",
      });
      const result = await call<RankingsResponse>(
        "GET",
        `/api/logs/rankings/by-dimension?${query.toString()}`,
        undefined,
      );
      return (result?.rankings ?? []).map((row) => ({
        customerId: row.id,
        requests: row.total_requests ?? 0,
        costUsd: row.total_cost ?? 0,
      }));
    },

    /**
     * Every model of every configured provider, with its catalog price.
     *
     * With `keyIds`, the gateway narrows each provider's models to those the
     * given provider keys serve and names them in `accessible_by_keys`. A
     * provider that has none of the keys comes back unfiltered, without
     * that field: callers that filter must require it.
     */
    listModels: async (keyIds?: string[]): Promise<GatewayModel[]> => {
      const filter = keyIds?.length
        ? `&keys=${encodeURIComponent(keyIds.join(","))}`
        : "";
      const models: GatewayModel[] = [];
      for (let offset = 0; ; offset += MODEL_PAGE_SIZE) {
        const page = await call<ModelDetailsResponse>(
          "GET",
          `/api/models/details?limit=${MODEL_PAGE_SIZE}&offset=${offset}${filter}`,
          undefined,
        );
        const rows = page?.models ?? [];
        models.push(...rows);
        if (
          rows.length < MODEL_PAGE_SIZE ||
          models.length >= (page?.total ?? 0)
        ) {
          return models;
        }
      }
    },

    /**
     * Every provider key the gateway holds. Only the fields named here are
     * passed on: the gateway redacts the secret, and it never leaves this
     * function either way.
     */
    listProviderKeys: async (): Promise<GatewayProviderKey[]> => {
      const rows = await call<ProviderKeyResponse[]>(
        "GET",
        "/api/keys",
        undefined,
      );
      return (rows ?? []).flatMap((row) =>
        row.key_id && row.provider
          ? [
              {
                id: row.key_id,
                name: row.name ?? "",
                provider: row.provider,
                isEnabled: row.enabled ?? true,
              },
            ]
          : [],
      );
    },

    /** Every provider with its keys. One request per provider for the keys. */
    listProviders: async (): Promise<GatewayProvider[]> => {
      const list = await call<{ providers?: ProviderResponse[] }>(
        "GET",
        "/api/providers",
        undefined,
      );
      return Promise.all(
        (list?.providers ?? []).flatMap((provider) => {
          const name = provider.name;
          if (!name) {
            return [];
          }
          return [
            call<{ keys?: ProviderKeyDetailsResponse[] }>(
              "GET",
              `/api/providers/${encodeURIComponent(name)}/keys`,
              undefined,
            ).then((keys) => ({
              name,
              baseProvider:
                provider.custom_provider_config?.base_provider_type ?? null,
              baseUrl: provider.network_config?.base_url || null,
              stream: provider.custom_provider_config
                ? {
                    sendsNoDoneMarker:
                      provider.custom_provider_config
                        .does_not_send_done_marker ?? false,
                    usageComesLast:
                      provider.custom_provider_config.wait_for_usage ?? false,
                  }
                : null,
              status: provider.provider_status ?? "",
              keys: (keys?.keys ?? []).map(toProviderKey),
            })),
          ];
        }),
      );
    },

    /**
     * Which provider's protocol a provider speaks: its own name, or for a
     * provider of our own the one it is built on. Undefined when the gateway
     * has no such provider.
     */
    getProviderBase: async (name: string): Promise<string | undefined> => {
      const provider = await call<ProviderResponse>(
        "GET",
        `/api/providers/${encodeURIComponent(name)}`,
        undefined,
        { allowNotFound: true },
      );
      if (!provider) {
        return undefined;
      }
      return provider.custom_provider_config?.base_provider_type || name;
    },

    /** One key as the gateway shows it: masked. Undefined when it has no such key. */
    getProviderKey: async (
      provider: string,
      keyId: string,
    ): Promise<GatewayProviderKeyDetails | undefined> => {
      const key = await call<ProviderKeyDetailsResponse>(
        "GET",
        `/api/providers/${encodeURIComponent(provider)}/keys/${encodeURIComponent(keyId)}`,
        undefined,
        { allowNotFound: true },
      );
      return key ? toProviderKey(key) : undefined;
    },

    /**
     * What each provider this gateway supports needs from a key (ADR 0021).
     * The gateway is the only place that knows: nothing here lists providers.
     */
    /**
     * The rate limits each provider last reported per key and model, the lowest each was seen
     * at, and the refusals each key met, in the gateway's window (ADR 0023). Live: the gateway
     * keeps them in memory, so after a restart it starts empty.
     */
    listProviderLimits: async (): Promise<GatewayProviderLimits> => {
      const answer = await call<ProviderLimitsResponse>(
        "GET",
        "/api/provider-limits",
        undefined,
      );
      return {
        windowMinutes: answer?.window_minutes ?? 60,
        keys: (answer?.keys ?? []).flatMap((key) =>
          key.provider && key.key_id
            ? [
                {
                  provider: key.provider,
                  keyId: key.key_id,
                  keyName: key.key_name ?? "",
                  models: (key.models ?? []).flatMap((model) =>
                    model.model && model.observed_at
                      ? [
                          {
                            model: model.model,
                            observedAt: model.observed_at,
                            reportsLimits: model.reports_limits ?? false,
                            limits: (model.limits ?? []).flatMap((limit) =>
                              limit.name
                                ? [
                                    {
                                      name: limit.name,
                                      limit: limit.limit ?? null,
                                      remaining: limit.remaining ?? null,
                                      resetsAt: limit.resets_at ?? null,
                                      resetRaw: limit.reset_raw || null,
                                      lowestRemaining:
                                        limit.lowest_remaining ?? null,
                                      lowestLimit: limit.lowest_limit ?? null,
                                      lowestAt: limit.lowest_at ?? null,
                                    },
                                  ]
                                : [],
                            ),
                          },
                        ]
                      : [],
                  ),
                  refusals: (key.refusals ?? []).flatMap((refusal) =>
                    refusal.class
                      ? [
                          {
                            class: refusal.class,
                            inWindow: refusal.in_window ?? 0,
                            lastAt: refusal.last_at ?? null,
                          },
                        ]
                      : [],
                  ),
                },
              ]
            : [],
        ),
      };
    },

    listProviderKinds: async (): Promise<GatewayProviderKinds> => {
      const answer = await call<ProviderKindsResponse>(
        "GET",
        "/api/provider-kinds",
        undefined,
      );
      return {
        providers: (answer?.providers ?? []).flatMap((kind) =>
          kind.name
            ? [
                {
                  name: kind.name,
                  isCustomBase: kind.is_custom_base ?? false,
                  isKeyValueOptional: kind.is_key_value_optional ?? false,
                  keySchema: kind.key_schema ?? { type: "object" },
                  secretFields: kind.secret_fields ?? ["value"],
                },
              ]
            : [],
        ),
        customRequestTypes: answer?.custom_request_types ?? [],
        maxCustomNameLength: answer?.max_custom_name_length ?? 0,
        modelModes: answer?.model_modes ?? [],
      };
    },

    /** The gateway checks the name and the address; its refusal comes back as a GatewayError. */
    createProvider: async ({
      name,
      baseProvider,
      baseUrl,
      stream,
    }: NewGatewayProvider) => {
      await call("POST", "/api/providers", {
        provider: name,
        ...(baseProvider
          ? {
              custom_provider_config: {
                base_provider_type: baseProvider,
                does_not_send_done_marker: stream?.sendsNoDoneMarker ?? false,
                wait_for_usage: stream?.usageComesLast ?? false,
              },
            }
          : {}),
        ...(baseUrl ? { network_config: { base_url: baseUrl } } : {}),
      });
    },

    /** Deletes the provider's keys with it. A provider that is already gone counts as deleted. */
    deleteProvider: async (name: string) => {
      await call(
        "DELETE",
        `/api/providers/${encodeURIComponent(name)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /** The value goes to the gateway and nowhere else; what comes back is masked. */
    createProviderKey: async (
      provider: string,
      { name, value, models, weight, config }: NewGatewayProviderKey,
    ): Promise<GatewayProviderKeyDetails> => {
      const key = await call<ProviderKeyDetailsResponse>(
        "POST",
        `/api/providers/${encodeURIComponent(provider)}/keys`,
        {
          // the blocks first: no block may replace a field named here
          ...config,
          name,
          value: value ?? "",
          models: models ?? ["*"],
          weight: weight ?? 1,
          use_for_batch_api: true,
        },
      );
      return toProviderKey(key ?? {});
    },

    updateProviderKey: async (
      provider: string,
      keyId: string,
      {
        name,
        value,
        models,
        weight,
        isEnabled,
        config,
      }: GatewayProviderKeyChange,
    ): Promise<GatewayProviderKeyDetails> => {
      const key = await call<ProviderKeyDetailsResponse>(
        "PUT",
        `/api/providers/${encodeURIComponent(provider)}/keys/${encodeURIComponent(keyId)}`,
        {
          // the blocks first: no block may replace a field named here
          ...config,
          ...(name === undefined ? {} : { name }),
          ...(value === undefined ? {} : { value }),
          ...(models === undefined ? {} : { models }),
          ...(weight === undefined ? {} : { weight }),
          ...(isEnabled === undefined ? {} : { enabled: isEnabled }),
          use_for_batch_api: true,
        },
      );
      return toProviderKey(key ?? {});
    },

    /** Every pricing override the gateway holds, whoever wrote it. */
    listPricingOverrides: async (): Promise<GatewayPricingOverride[]> => {
      const result = await call<{
        pricing_overrides?: PricingOverrideResponse[] | null;
      }>("GET", "/api/governance/pricing-overrides", undefined);
      return (result?.pricing_overrides ?? []).map(toPricingOverride);
    },

    /** The gateway applies it to new requests before it answers. */
    createPricingOverride: async (
      input: PricingOverrideInput,
    ): Promise<GatewayPricingOverride> => {
      const created = await call<{
        pricing_override?: PricingOverrideResponse;
      }>(
        "POST",
        "/api/governance/pricing-overrides",
        pricingOverrideBody(input),
      );
      if (!created?.pricing_override?.id) {
        throw new GatewayError(
          "gateway created a pricing override without an id",
        );
      }
      return toPricingOverride(created.pricing_override);
    },

    /** Replaces the override whole, its patch included. One that is gone is a 404 GatewayError. */
    updatePricingOverride: async (
      id: string,
      input: PricingOverrideInput,
    ): Promise<GatewayPricingOverride> => {
      const updated = await call<{
        pricing_override?: PricingOverrideResponse;
      }>(
        "PUT",
        `/api/governance/pricing-overrides/${encodeURIComponent(id)}`,
        pricingOverrideBody(input),
      );
      return toPricingOverride(updated?.pricing_override ?? { id });
    },

    /** One that is already gone counts as deleted. */
    deletePricingOverride: async (id: string) => {
      await call(
        "DELETE",
        `/api/governance/pricing-overrides/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /**
     * Defines a model the datasheet does not know, or replaces its definition.
     * The gateway refuses it for a model the synced datasheet does have.
     */
    saveCustomModel: async ({
      provider,
      model,
      mode,
      contextLength,
      maxInputTokens,
      maxOutputTokens,
      inputModalities,
      outputModalities,
    }: CustomModelDefinition) => {
      await call("PUT", "/api/models/datasheet/overrides", {
        provider,
        model,
        mode,
        is_custom: true,
        pricing_patch: {
          ...(contextLength === undefined
            ? {}
            : { context_length: contextLength }),
          ...(maxInputTokens === undefined
            ? {}
            : { max_input_tokens: maxInputTokens }),
          max_output_tokens: maxOutputTokens,
          architecture: {
            input_modalities: inputModalities,
            output_modalities: outputModalities,
          },
        },
      });
    },

    /** Removes a datasheet override; for a custom row, the row with it. Already gone counts as removed. */
    deleteDatasheetOverride: async (id: string) => {
      await call(
        "DELETE",
        `/api/models/datasheet/overrides/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /** Every datasheet row of one provider, as the gateway synced it and as it charges it. */
    listDatasheetEntries: async (
      provider: string,
    ): Promise<GatewayDatasheetEntry[]> => {
      const entries: GatewayDatasheetEntry[] = [];
      for (let offset = 0; ; offset += DATASHEET_PAGE_SIZE) {
        const query = new URLSearchParams({
          provider,
          limit: String(DATASHEET_PAGE_SIZE),
          offset: String(offset),
        });
        const page = await call<DatasheetPageResponse>(
          "GET",
          `/api/models/datasheet?${query.toString()}`,
          undefined,
        );
        const rows = page?.entries ?? [];
        entries.push(
          ...rows.map((row) => ({
            provider: row.provider ?? "",
            model: row.model ?? "",
            mode: row.mode ?? "",
            isCustom: row.is_custom ?? false,
            upstream: row.upstream ?? null,
            effective: row.effective ?? null,
            overrideIds: (row.overrides ?? []).flatMap((override) =>
              override.id ? [override.id] : [],
            ),
          })),
        );
        if (
          rows.length < DATASHEET_PAGE_SIZE ||
          entries.length >= (page?.total_count ?? 0)
        ) {
          return entries;
        }
      }
    },

    /** Reads the price list again now, instead of waiting for the next scheduled sync. */
    syncPrices: async () => {
      await call("POST", "/api/pricing/force-sync", {});
    },

    /** A key that is already gone counts as deleted. */
    /**
     * Deletes what a batch keeps at its provider (its files, or the batch itself), with the key
     * that created it (C8). False when the gateway has no record of the batch.
     */
    deleteBatchJob: async (provider: string, batchId: string) => {
      const deleted = await call<{ deleted: string[] }>(
        "DELETE",
        `/api/batch-jobs/${encodeURIComponent(provider)}/${encodeURIComponent(batchId)}`,
        undefined,
        { allowNotFound: true },
      );
      return deleted !== undefined;
    },

    /**
     * Calls an inference route as a customer, with the customer's own key, and hands back the
     * gateway's answer untouched, to pass on as it streams (a video's bytes; C8).
     */
    asKeyRaw: async (
      authorization: string,
      path: string,
    ): Promise<Response> => {
      try {
        return await fetchImpl(`${base}${path}`, {
          method: "GET",
          headers: { Authorization: authorization },
          signal: AbortSignal.timeout(INFERENCE_TIMEOUT_MS),
        });
      } catch (error) {
        throw new GatewayError(
          `gateway GET ${path} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },

    /**
     * Calls an inference route as a customer, with the customer's own key, as the edge would pass
     * it: the gateway authenticates, holds and binds what it makes to that key. The answer comes
     * back whatever its status, with the gateway's request id.
     */
    asKey: async (
      authorization: string,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<GatewayKeyAnswer> => {
      let response: Response;
      try {
        response = await fetchImpl(`${base}${path}`, {
          method,
          headers: {
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
            Authorization: authorization,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(INFERENCE_TIMEOUT_MS),
        });
      } catch (error) {
        throw new GatewayError(
          `gateway ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const text = await response.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return {
        status: response.status,
        body: json,
        requestId: response.headers.get("x-request-id") ?? "",
      };
    },

    deleteProviderKey: async (provider: string, keyId: string) => {
      await call(
        "DELETE",
        `/api/providers/${encodeURIComponent(provider)}/keys/${encodeURIComponent(keyId)}`,
        undefined,
        { allowNotFound: true },
      );
    },

    /** Asks the provider which models it serves now, instead of waiting for the next sync. */
    refreshProviderModels: async (provider: string) => {
      await call(
        "POST",
        `/api/providers/${encodeURIComponent(provider)}/refresh-models`,
        {},
      );
    },

    /** A key that is already gone counts as deleted. */
    deleteVirtualKey: async (id: string) => {
      await call(
        "DELETE",
        `/api/governance/virtual-keys/${encodeURIComponent(id)}`,
        undefined,
        { allowNotFound: true },
      );
    },
  };
};

export type GatewayClient = ReturnType<typeof createGatewayClient>;
